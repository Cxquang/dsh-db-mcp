
    /** Re-render on locale switch / late dictionary registration. */
    function useLocale() {
      const service = localeService
      const subscribe = React.useCallback(
        (onChange) => (typeof service?.subscribe === 'function' ? service.subscribe(onChange) : () => {}),
        [service],
      )
      const getSnapshot = React.useCallback(
        () => (typeof service?.getSnapshot === 'function' ? service.getSnapshot() : 0),
        [service],
      )
      React.useSyncExternalStore(subscribe, getSnapshot)
      return service
    }

    /** The active locale id, under either shape of the locale service.
     *  DSH's service answers `getLocale()` with a snapshot whose `active` is the
     *  id; the standalone page's shell (ui/shell.js) is smaller and only has a
     *  `language` getter. Reading just one of them silently pinned every link to
     *  the English page the moment the panel left DSH. */
    function activeLocale(service) {
      if (!service) return ''
      if (typeof service.getLocale === 'function') {
        const snapshot = service.getLocale()
        if (snapshot && snapshot.active) return String(snapshot.active)
      }
      if (typeof service.language === 'string') return service.language
      return ''
    }

    /* ---------- theme-aware solid surfaces ----------
       A custom theme may paint translucent surfaces over a wallpaper: cards then
       dissolve into the picture and labels lose contrast. Re-derive solid
       equivalents of the alias tokens from the active palette and overlay them
       on the panel subtree, so the panel reads the same on white, black and
       wallpapered themes.

       A theme can also give plugins their own tokens (the maid-atelier skin
       paints label colours on `[data-plugin-panel]`, not on the root), and the
       theme service's snapshot does not carry those. A hidden probe carrying
       `data-plugin-panel` therefore sits under `<body>` and its computed style
       is read for the tokens the stylesheet needs. When the canvas itself is
       transparent (`bg-base` alpha ≈ 0) the page keeps a truly transparent
       background and every well/input/table that cannot show the wallpaper
       uses the derived opaque `--dbmcp-recess` instead. */

    let themeService = null
    const themeSubs = new Set()
    const NO_PALETTE = Object.freeze({})
    let paletteCache = NO_PALETTE
    let paletteKey = ''
    let probeTokens = null
    let probeTokensKey = ''
    let probeNode = null
    let probeObserver = null

    /* The alias tokens the stylesheet reads, in one list so the probe, the
       snapshot key and the palette cannot drift apart. */
    const PALETTE_TOKENS = [
      '--dsw-alias-bg-base',
      '--dsw-alias-bg-layer-1',
      '--dsw-alias-bg-layer-2',
      '--dsw-alias-border-l1',
      '--dsw-alias-border-l2',
      '--dsw-alias-label-primary',
      '--dsw-alias-label-secondary',
      '--dsw-alias-brand-primary',
      '--dsw-alias-state-success-primary',
      '--dsw-alias-state-warn-primary',
      '--dsw-alias-state-error-primary',
      '--dsw-alias-state-idle-primary',
    ]

    function parseColor(value) {
      if (typeof value !== 'string') return null
      const text = value.trim()
      if (!text) return null
      if (text.toLowerCase() === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
      let match = /^#([0-9a-f]{3,8})$/i.exec(text)
      if (match) {
        let hex = match[1]
        if (hex.length === 3 || hex.length === 4) hex = hex.split('').map((part) => part + part).join('')
        if (hex.length !== 6 && hex.length !== 8) return null
        return {
          r: parseInt(hex.slice(0, 2), 16),
          g: parseInt(hex.slice(2, 4), 16),
          b: parseInt(hex.slice(4, 6), 16),
          a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
        }
      }
      match = /^rgba?\(([^)]+)\)$/i.exec(text)
      if (!match) return null
      const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number)
      if (parts.length < 3 || parts.slice(0, 3).some((item) => !Number.isFinite(item))) return null
      const alpha = parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1
      return { r: parts[0], g: parts[1], b: parts[2], a: Math.max(0, Math.min(1, alpha)) }
    }

    function composite(color, base) {
      const alpha = Math.max(0, Math.min(1, color.a))
      return {
        r: color.r * alpha + base.r * (1 - alpha),
        g: color.g * alpha + base.g * (1 - alpha),
        b: color.b * alpha + base.b * (1 - alpha),
        a: 1,
      }
    }

    function mixColor(from, to, weight) {
      return {
        r: from.r + (to.r - from.r) * weight,
        g: from.g + (to.g - from.g) * weight,
        b: from.b + (to.b - from.b) * weight,
        a: 1,
      }
    }

    function drift(a, b) {
      return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b))
    }

    function toCss(color) {
      const channel = (value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')
      return '#' + channel(color.r) + channel(color.g) + channel(color.b)
    }

    function paletteOf(snapshot, probeTokensIn) {
      const active = (snapshot && snapshot.active) || {}
      const tokens = { ...(active.tokens || {}), ...(probeTokensIn || {}) }
      const dark = active.colorScheme === 'dark'
      const floor = dark ? { r: 12, g: 12, b: 14, a: 1 } : { r: 255, g: 255, b: 255, a: 1 }
      const token = (name) => parseColor(tokens[name])

      const baseRaw = token('--dsw-alias-bg-base')
      /* A skin that paints a wallpaper behind the app gives the plugin a fully
         transparent canvas. Keep the page truly transparent then, and hand the
         surfaces that cannot show a picture the derived opaque recess. */
      const transparent = Boolean(baseRaw && baseRaw.a <= 0.02)
      const canvas = baseRaw ? composite(baseRaw, floor) : floor
      const keepRaw = (name, fallback) => {
        if (transparent) {
          const text = typeof tokens[name] === 'string' ? tokens[name].trim() : ''
          if (text) return text
        }
        return fallback
      }

      const layerRaw = token('--dsw-alias-bg-layer-1')
      let surface = layerRaw ? composite(layerRaw, canvas) : canvas
      const layer2Raw = token('--dsw-alias-bg-layer-2')
      let surface2 = layer2Raw ? composite(layer2Raw, surface) : surface

      const inkRaw = token('--dsw-alias-label-primary') || (dark ? { r: 232, g: 232, b: 236, a: 1 } : { r: 26, g: 26, b: 30, a: 1 })
      const ink = composite(inkRaw, canvas)

      /* On a pure black or pure white scheme the theme's layers collapse onto the
         canvas; lift them a little so cards still separate from the page. */
      if (drift(surface, canvas) < 8) surface = mixColor(canvas, ink, dark ? 0.14 : 0.05)
      if (drift(surface2, surface) < 8) surface2 = mixColor(surface, ink, dark ? 0.2 : 0.07)

      const secondRaw = token('--dsw-alias-label-secondary')
      const ink2 = secondRaw ? composite(secondRaw, surface) : mixColor(surface, ink, 0.45)

      const lineRaw = token('--dsw-alias-border-l1')
      let line = lineRaw ? composite(lineRaw, surface) : mixColor(surface, ink, 0.16)
      if (drift(line, surface) < 10) line = mixColor(surface, ink, 0.18)
      const line2Raw = token('--dsw-alias-border-l2')
      let line2 = line2Raw ? composite(line2Raw, surface2) : mixColor(surface2, ink, 0.24)
      if (drift(line2, surface2) < 10) line2 = mixColor(surface2, ink, 0.26)

      const accent = (name, fallback) => {
        const raw = token(name)
        if (!raw) return fallback
        return raw.a >= 0.999 ? raw : composite(raw, surface)
      }

      return {
        '--dsw-alias-bg-base': transparent ? 'transparent' : toCss(canvas),
        '--dsw-alias-bg-layer-1': keepRaw('--dsw-alias-bg-layer-1', toCss(surface)),
        '--dsw-alias-bg-layer-2': keepRaw('--dsw-alias-bg-layer-2', toCss(surface2)),
        '--dsw-alias-bg-overlay': keepRaw('--dsw-alias-bg-layer-2', toCss(surface2)),
        '--dsw-alias-border-l1': toCss(line),
        '--dsw-alias-border-l2': toCss(line2),
        '--dsw-alias-label-primary': toCss(ink),
        '--dsw-alias-label-secondary': toCss(ink2),
        '--dsw-alias-brand-primary': toCss(accent('--dsw-alias-brand-primary', { r: 36, g: 123, b: 191, a: 1 })),
        '--dsw-alias-state-success-primary': toCss(accent('--dsw-alias-state-success-primary', { r: 38, g: 158, b: 92, a: 1 })),
        '--dsw-alias-state-warn-primary': toCss(accent('--dsw-alias-state-warn-primary', { r: 191, g: 128, b: 20, a: 1 })),
        '--dsw-alias-state-error-primary': toCss(accent('--dsw-alias-state-error-primary', { r: 213, g: 68, b: 68, a: 1 })),
        '--dsw-alias-state-idle-primary': toCss(accent('--dsw-alias-state-idle-primary', mixColor(surface, ink, 0.4))),
        /* Surfaces that cannot show the wallpaper (wells, inputs, tables, text on
           a filled accent) need an opaque colour; this is the canvas flattened
           against the theme's floor, even when the page itself stays clear. */
        '--dbmcp-recess': toCss(canvas),
      }
    }

    /* The probe is a hidden div carrying `data-plugin-panel`: a skin paints
       plugin-only tokens (label colours, often on the panel attribute itself)
       that the theme service's snapshot does not carry. Reading the computed
       style from such a node is the only way those tokens reach the panel. */
    function probeKeyOf(tokens) {
      let key = ''
      for (const name of PALETTE_TOKENS) key += name + ':' + (tokens && tokens[name] ? tokens[name] : '') + ';'
      return key
    }

    function readProbeTokens() {
      if (typeof document === 'undefined' || !probeNode) return null
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(probeNode) : null
      if (!style) return null
      const tokens = {}
      let any = false
      for (const name of PALETTE_TOKENS) {
        const value = String(style.getPropertyValue(name) || '').trim()
        if (value) {
          tokens[name] = value
          any = true
        }
      }
      return any ? tokens : null
    }

    function syncProbeTokens() {
      const tokens = readProbeTokens()
      const key = probeKeyOf(tokens)
      if (key === probeTokensKey && (tokens === null) === (probeTokens === null)) return
      probeTokensKey = key
      probeTokens = tokens
      refreshPalette()
    }

    function ensureProbe() {
      if (typeof document === 'undefined' || !document.body) return
      if (!probeNode || !probeNode.isConnected) {
        const node = document.createElement('div')
        node.setAttribute('data-plugin-panel', '')
        node.setAttribute('aria-hidden', 'true')
        node.style.display = 'none'
        document.body.appendChild(node)
        probeNode = node
      }
      syncProbeTokens()
    }

    function startProbeObserver() {
      ensureProbe()
      if (typeof MutationObserver !== 'function' || probeObserver) return
      const onChange = () => {
        ensureProbe()
        syncProbeTokens()
      }
      probeObserver = new MutationObserver(onChange)
      probeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: [
          'class',
          'style',
          'data-theme',
          'data-ds-dark-theme',
          'data-dsh-maid-atelier',
          'data-maid-panel-page',
        ],
      })
      if (document.documentElement) {
        probeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['class', 'style', 'data-theme', 'data-ds-dark-theme', 'data-dsh-maid-atelier'],
        })
      }
    }

    function refreshPalette() {
      paletteKey = ''
      themeSubs.forEach((notify) => notify())
    }

    function paletteSnapshot() {
      const service = themeService
      if (!service || typeof service.getTheme !== 'function') return NO_PALETTE
      let snapshot = null
      try {
        snapshot = service.getTheme()
      } catch (error) {
        return NO_PALETTE
      }
      const key =
        `${(snapshot && snapshot.revision) || ''}:${(snapshot && snapshot.preference) || ''}:` +
        probeKeyOf(probeTokens)
      if (key !== paletteKey) {
        paletteKey = key
        paletteCache = paletteOf(snapshot, probeTokens)
      }
      return paletteCache
    }

    function subscribeTheme(onChange) {
      themeSubs.add(onChange)
      return () => {
        themeSubs.delete(onChange)
      }
    }

    function useThemePalette() {
      return React.useSyncExternalStore(subscribeTheme, paletteSnapshot, paletteSnapshot)
    }

    function fmt(text, values) {
      return String(text).replace(/\{(\w+)\}/g, (all, key) => (values && values[key] !== undefined ? String(values[key]) : all))
    }

    /**
     * Why the engine offered this column as a place to start a trace.
     *
     * `entry_candidates` returns a fixed set of English reasons ("primary key",
     * "an edge of the relation graph points here", …). They are a closed set, so
     * they are translated here rather than carried as codes; anything the engine
     * adds later still shows through untranslated, which is the honest default.
     *
     * The keys are spelled out at their call sites on purpose: the dictionary
     * guard in dev/i18n.test.mjs finds a translated key by looking for a literal
     * translation call in the source, so a key that only ever appears as a table
     * value would be reported as dead copy.
     */
    const candidateReason = (t, reason) => {
      const value = String(reason || '').trim()
      if (value === 'named by the caller') return t('trace.whyNamed')
      if (value === 'an edge of the relation graph points here') return t('trace.whyEdge')
      if (value === 'primary key') return t('trace.whyPrimaryKey')
      if (value === 'indexed, and the name looks like a key') return t('trace.whyIndexedKey')
      if (value === 'indexed') return t('trace.whyIndexed')
      return value
    }

    /**
     * Localized sentence for one backend machine code, or '' when this build has
     * never heard of it.
     *
     * The backend reports `{code, message, hint}` and its message is English on
     * purpose: the same string is read by the agent, which has no locale. So the
     * panel translates the code and keeps the English as the fallback for a code
     * an older page does not know — never the other way round, or a Chinese
     * reader would get the driver's sentence with a Chinese prefix glued on.
     *
     * Written as if-chains rather than a lookup table on purpose: the i18n guard
     * counts translation call sites, so a key reached only through a variable
     * would be reported as dead copy.
     */
    function codeText(t, code) {
      const value = String(code || '')
      if (value === 'db_error') return t('code.dbError')
      if (value === 'user_error') return t('code.userError')
      if (value === 'infra_error') return t('code.infraError')
      if (value === 'needs_confirm') return t('code.needsConfirm')
      if (value === 'timeout') return t('code.timeout')
      if (value === 'probe_failed') return t('code.probeFailed')
      if (value === 'probe_timeout') return t('code.probeTimeout')
      if (value === 'probe.file_missing') return t('code.probeFileMissing')
      if (value === 'probe.no_driver') return t('code.probeNoDriver')
      if (value === 'probe.unknown_kind') return t('code.probeUnknownKind')
      if (value === 'probe.broken_secret') return t('code.probeBrokenSecret')
      if (value === 'probe.unreachable') return t('code.probeUnreachable')
      if (value === 'no_edges') return t('code.noEdges')
      if (value === 'edges_pending') return t('code.edgesPending')
      if (value === 'no_entry') return t('code.noEntry')
      if (value === 'depth_limit') return t('code.depthLimit')
      if (value === 'step_limit') return t('code.stepLimit')
      if (value === 'step_failed') return t('code.stepFailed')
      if (value === 'condition_failed') return t('code.conditionFailed')
      if (value === 'scene_empty') return t('code.sceneEmpty')
      if (value === 'alias_failed') return t('code.aliasFailed')
      if (value === 'alias_timeout') return t('code.aliasTimeout')
      if (value === 'alias_no_column') return t('code.aliasNoColumn')
      if (value === 'alias_needs_confirm') return t('code.aliasNeedsConfirm')
      if (value === 'alias_bind_failed') return t('code.aliasBindFailed')
      if (value === 'weak_bad_column') return t('code.weakBadColumn')
      if (value === 'weak_needs_confirm') return t('code.weakNeedsConfirm')
      if (value === 'weak_timeout') return t('code.weakTimeout')
      if (value === 'would_overwrite') return t('code.wouldOverwrite')
      if (value === 'needs_schema') return t('code.needsSchema')
      if (value === 'passphrase_required') return t('code.passphraseRequired')
      if (value === 'passphrase_rejected') return t('code.passphraseRejected')
      return ''
    }

    /**
     * Localized sentence for a failure, with the backend's English kept as the
     * detail when the two differ.
     *
     * `error` is either a backend envelope (`{code, message, hint}`) or a bare
     * message string. A translation replaces the sentence, it does not hide what
     * came back: the original stays in parentheses, because the person pasting a
     * report into an issue needs the string the driver actually produced.
     */
    function failureText(t, error, fallback) {
      const failure = error && typeof error === 'object' ? error : null
      const raw = failure ? String(failure.message || '').trim() : String(error || '').trim()
      const hint = failure && failure.hint ? String(failure.hint).trim() : ''
      const english = [raw, hint].filter(Boolean).join(' — ')
      const translated = failure && failure.code ? codeText(t, failure.code) : ''
      // An untranslated key (the service has no zh for it yet) comes back as the
      // key itself; showing that would be worse than the English we already have.
      if (!translated || translated === failure.code) return english || String(fallback || '')
      if (!english || english === translated) return translated
      return fmt(t('code.detail'), { text: translated, detail: english })
    }

    /* The one line an Error carries, taken out of whatever shape the Host sent.
     *
     * `error` is an envelope on the routes that follow the tool convention and a
     * plain string on the older ones. Interpolating the envelope straight into a
     * message is how `[object Object]` reached the screen, so the two shapes are
     * separated here once instead of at every call site. */
    function messageOf(payload, status) {
      if (!payload) return `HTTP ${status}`
      const error = payload.error
      if (typeof error === 'string' && error) return error
      if (error && typeof error === 'object' && error.message) return String(error.message)
      if (payload.message) return String(payload.message)
      return `HTTP ${status}`
    }

    async function apiGet(path) {
      const response = await fetch(API + path, { credentials: 'same-origin', headers: { accept: 'application/json' } })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data) {
        const payload = data || null
        const error = new Error(messageOf(payload, response.status))
        error.payload = payload
        throw error
      }
      return data
    }

    async function apiPost(path, body) {
      const response = await fetch(API + path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body || {}),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data) {
        const error = new Error(messageOf(data, response.status))
        error.payload = data
        throw error
      }
      return data
    }

    /* ---------------------------------------------------------------------
     * Remembering where the panel was.
     *
     * The panel is a slot: the chat takes it away and gives it back, and a
     * page that opens on the first tab every time makes the reader re-type a
     * value and re-pick a datasource for nothing. So the position, the typed
     * inputs and the create form's draft live in localStorage, keyed by one
     * object. Three rules keep that honest:
     *
     *   1. The store is optional. A private-mode or sandboxed page can throw on
     *      access — a panel that cannot remember is still a panel.
     *   2. Nothing secret is written. The draft is stored without its password,
     *      and a pasted connection string is only stored when it carries no
     *      password either; the OS secret store stays the one place for those.
     *   3. A stored value is a suggestion, not a fact. It is checked against
     *      what actually exists before it is used (a tab that no longer exists,
     *      a datasource that was deleted).
     * ------------------------------------------------------------------- */

    /** One key, so the panel's own state is one line in the browser console. */
    const PANEL_KEY = 'dsh-db-mcp:panel'

    /** localStorage when the page has one that works, else null. */
    function panelStore() {
      try {
        if (typeof localStorage === 'undefined' || !localStorage) return null
        return localStorage
      } catch (error) {
        return null
      }
    }

    function readPanel() {
      const store = panelStore()
      if (!store) return {}
      try {
        const raw = store.getItem(PANEL_KEY)
        const parsed = raw ? JSON.parse(raw) : null
        return parsed && typeof parsed === 'object' ? parsed : {}
      } catch (error) {
        return {}
      }
    }

    /** Merge one slice into the remembered state. Never throws. */
    function writePanel(patch) {
      const store = panelStore()
      if (!store) return
      try {
        store.setItem(PANEL_KEY, JSON.stringify({ ...readPanel(), ...patch }))
      } catch (error) {
        /* a full or blocked store must not break the page */
      }
    }

    /** Drop one slice — used when a draft has been saved, cancelled or deleted. */
    function forgetPanel(key) {
      const store = panelStore()
      if (!store) return
      try {
        const next = readPanel()
        delete next[key]
        store.setItem(PANEL_KEY, JSON.stringify(next))
      } catch (error) {
        /* same as writePanel */
      }
    }

    /** A draft is remembered without its password: only the server holds that. */
    function draftForStorage(draft) {
      if (!draft || typeof draft !== 'object') return null
      return { ...draft, password: '' }
    }

    /**
     * The pasted connection string, kept only while it carries no password.
     * `user:secret@host` is the one shape that must not reach browser storage;
     * the draft's own fields already hold host, user and database, so only the
     * secret is left for the reader to type again.
     */
    function rawForStorage(raw) {
      const text = String(raw || '')
      if (!text.trim()) return ''
      const parsed = parseConnectionText(text)
      return parsed && parsed.password ? '' : text
    }

    /**
     * The half-typed new source, laid over a fresh draft so a form saved by an
     * older version still opens with every field the current one expects.
     */
    function createDraftFrom(base) {
      const saved = readPanel().createDraft
      if (!saved || typeof saved !== 'object') return base
      return {
        ...base,
        ...saved,
        config: { ...base.config, ...(saved.config || {}) },
        password: '',
        /* The saved draft never holds a value for this box, so it cannot hold
           where one came from either — nor which connection it was for. */
        passwordSource: '',
        passwordTarget: '',
        passwordDropped: false,
      }
    }

    /** Once a source is saved the scratch draft has done its job. */
    function forgetCreateDraft() {
      forgetPanel('createDraft')
      forgetPanel('createRaw')
    }

    /* ---------------------------------------------------------------------
     * Which schema groups of the structure view are open.
     *
     * Stored as the OPEN ones, not the closed ones, because the page opens with
     * every group shut: a catalogue like GaussDB's has more schemas than a rail
     * can show, and the first thing a reader wants is the list of names, not
     * five hundred tables. An empty entry is therefore the default state and the
     * honest record of a reader who closed everything again.
     *
     * Kept per source: two databases have unrelated schemas, and a name carried
     * from one to the other would open a group nobody touched. Not a secret and
     * not derived data — just where the reader left the tree.
     * ------------------------------------------------------------------- */
    function readSchemaOpen(id) {
      const all = readPanel().schemaOpen
      const list = all && typeof all === 'object' ? all[String(id)] : null
      return Array.isArray(list) ? list.map((name) => String(name)) : []
    }

    function writeSchemaOpen(id, names) {
      const all = readPanel().schemaOpen
      const next = all && typeof all === 'object' ? { ...all } : {}
      const kept = (Array.isArray(names) ? names : []).map((name) => String(name))
      if (kept.length) next[String(id)] = kept
      else delete next[String(id)]
      writePanel({ schemaOpen: next })
    }

    /** A deleted source leaves no fold state behind for an id nobody can open. */
    function forgetSchemaOpen(id) {
      writeSchemaOpen(id, [])
    }

    /* ---------------------------------------------------------------------
     * Keeping the last answer.
     *
     * The inputs live in the browser store; the *results* do not. A result is
     * derived data the server can produce again, and it carries table rows —
     * somebody's amounts and names — which have no business sitting in a
     * browser store that any script on the origin can read. They live in this
     * module's memory instead: the panel is unmounted and re-created inside the
     * same loaded bundle, so a walk that was just run is still on screen when
     * the panel is reopened, without a copy of the rows being written down.
     * A full page reload starts from an empty page again, which is also the
     * honest answer: the connection may be gone by then.
     * ------------------------------------------------------------------- */
    const panelResults = { trace: null, graph: null, sql: null }

    /** Hold one page's last answer, in memory only. */
    function keepResult(name, value) {
      panelResults[name] = value || null
    }

    function readResult(name) {
      return panelResults[name] || null
    }

    /** Sidebar icon: a stacked-database glyph drawn with currentColor. */
    function SidebarIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 20
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('ellipse', { cx: 12, cy: 5.5, rx: 7.5, ry: 3 }),
        h('path', { d: 'M4.5 5.5v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-6' }),
        h('path', { d: 'M4.5 11.5v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-6' }),
      )
    }

    /* The header is skipped entirely when the card carries no title, aside or
       actions. The list card passes title: null and draws its own header, and a
       header that renders empty still took its min-height plus its margin —
       thirty pixels of nothing above the list, measured. */
    function Card(props) {
      const head =
        props.title == null && props.aside == null && props.actions == null
          ? null
          : h(
              'header',
              { className: 'dbmcp-card-head' },
              props.title == null ? null : h('h2', { className: 'dbmcp-card-title' }, props.title),
              props.aside == null ? null : h('span', { className: 'dbmcp-pill' }, props.aside),
              props.actions == null ? null : h('div', { className: 'dbmcp-card-actions' }, props.actions),
            )
      /* A card whose children are all short blocks needs a body of its own: see
         `.dbmcp-card.is-share`. Passing the class here keeps that decision in the
         page that has the problem instead of in the shared component. */
      const surface = props.className ? `dbmcp-card ${props.className}` : 'dbmcp-card'
      return h('section', { className: surface }, head, props.children)
    }

    /** One card per line, matching the audit entries below it. */
    function Row(props) {
      return h(
        'div',
        { className: 'dbmcp-row' },
        h('span', { key: 'k', className: 'dbmcp-k' }, props.label),
        h('div', { key: 'v', className: 'dbmcp-v' }, props.children),
      )
    }

    function Field(props) {
      return h(
        'div',
        { className: 'dbmcp-cell' + (props.wide ? ' dbmcp-wide' : '') },
        h('label', { className: 'dbmcp-label' }, props.label),
        props.children,
        props.hint ? h('div', { className: 'dbmcp-hint' }, props.hint) : null,
      )
    }

    /** The default for every handler on a page rendered without one. */
    function ignoreSql() {}

    /**
     * One line per source, saying only what that source said.
     *
     * The facts are the tool's own and in the tool's own order — which source,
     * how much came back or how much changed, how long it took — because the
     * page should not invent a second reading of the same answer. A source that
     * failed keeps its error beside its own id: the whole point of a fan-out is
     * that one source's failure is not another source's success, so the error
     * goes through `failureText` like every other failed call in the panel.
     *
     * Rows are only drawn per source when there is no merged table to draw:
     * with a merge, the merged table already holds every row and repeating
     * them would make the page as long as the data is. Without one — the merge
     * was skipped because two sources answered with different columns — each
     * source's own table is the only way to see what it actually said.
     */
    function SqlSourceAnswer(props) {
      const entry = props.entry || {}
      const source = entry.datasource || {}
      const id = source.id || entry.id || ''
      const elapsed = Number(entry.elapsedMs)
      const changed = typeof entry.affectedRows === 'number'
      const columns = Array.isArray(entry.columns) ? entry.columns : []
      const rows = Array.isArray(entry.rows) ? entry.rows : []
      /* The counts are the readouts the tool prints, not new prose: a changed
         statement says how many rows it touched, a read says how many came back.
         `audit.rows` is the panel's existing "{n} row(s)" — reused rather than
         given a second wording that would say the same thing differently. */
      const cut = entry.truncated === true ? ' ' + props.t('sql.truncated') : ''
      const detail = changed
        ? String(entry.affectedRows)
        : fmt(props.t('audit.rows'), { n: entry.rowCount || 0 }) + cut
      const ownTable = props.ownRows === true && columns.length > 0 && rows.length > 0
      /* Five answers — especially five failures, each with a paragraph from the
         driver — push the merged table off the screen. A folded card keeps the
         line that identifies the source and how long it took, and drops the
         sentence and the table underneath it. */
      const folded = props.folded === true
      return h(
        'div',
        { className: 'dbmcp-sql-source' + (entry.ok ? '' : ' is-error') + (folded ? ' is-folded' : '') },
        h(
          'div',
          { className: 'dbmcp-inline' },
          h('button', {
            className: 'dbmcp-fold' + (folded ? '' : ' is-open'),
            type: 'button',
            'aria-expanded': !folded,
            'aria-label': folded ? props.t('sql.unfoldCard') : props.t('sql.foldCard'),
            title: folded ? props.t('sql.unfoldCard') : props.t('sql.foldCard'),
            onClick: () => {
              if (props.onToggle) props.onToggle(id)
            },
          }),
          h('span', { className: 'dbmcp-label' }, id),
          entry.ok ? null : h('span', { className: 'dbmcp-pill' }, props.t('sql.failed')),
          Number.isFinite(elapsed) ? h('span', { className: 'dbmcp-hint' }, `${elapsed}ms`) : null,
          /* The headline count stays visible while folded: it is the one number
             that tells two answers apart without opening either. */
          folded && entry.ok ? h('span', { className: 'dbmcp-hint' }, detail) : null,
        ),
        folded
          ? null
          : entry.ok
            ? h('div', { className: 'dbmcp-hint' }, detail)
            : h('p', { className: 'dbmcp-hint dbmcp-edge-error' }, failureText(props.t, entry.error || {}, '')),
        folded || !ownTable ? null : h(DataTable, { className: 'dbmcp-sql-own-table', columns, rows }),
      )
    }

    /**
     * One table cell, as text.
     *
     * A cell is whatever JSON arrived: a number, a boolean, a null for a column
     * the row did not fill — and a short row is simply missing the index. Those
     * two absences are the empties a database calls NULL, and that is what the
     * agent-side renderer prints (`tableText` in `src/tools.js`), so this is
     * the same word here: one table must not tell two stories about an empty
     * cell. `String(null)` printed `null` and `String(undefined)` printed
     * `undefined`, which reads as data rather than as an absence.
     *
     * Headers go through it too: a column name cannot be null today, but one
     * renderer for both is simpler than two rules that only differ by accident.
     */
    function tableCell(value) {
      return value === null || value === undefined ? 'NULL' : String(value)
    }

    /**
     * A value read as a number, or `null` when it is not one.
     *
     * A column's type is a fact about one source and the merged table keeps the
     * shape the sources sent: `numeric(12,2)` arrives as the string `"9.00"`
     * because the server stringifies a `Decimal`, while a sqlite shard sends
     * numbers as numbers. So the same column can be TEXT on one shard and a
     * number on the next, and sorting that column as text puts `"10"` before
     * `"9"`. A string counts only when it is a finite decimal literal, which
     * keeps `"0x10"`, `"inf"`, `"nan"`, `"1_0"` and `""` text: reading those as
     * numbers would order a version column as a quantity. `true` is not a
     * number here either — a flag column is not a quantity.
     */
    const NUMBER_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
    function sqlNumber(value) {
      if (typeof value === 'number') return Number.isFinite(value) ? value : null
      if (typeof value === 'string') {
        const text = value.trim()
        if (!NUMBER_TEXT.test(text)) return null
        const parsed = Number(text)
        return Number.isFinite(parsed) ? parsed : null
      }
      return null
    }

    /**
     * One comparison for the merged table's header sort.
     *
     * The server sorts with the same rules (`_order_key`): a NULL is not
     * the smallest value but the absence of one and sorts last either way;
     * numbers compare as numbers, including a number that arrived as text;
     * and a pair of different types compares as text so a shard that spelled a
     * column differently cannot make the sort throw halfway through.
     */
    function sqlCompare(one, other, descending) {
      const empty = (value) => value === null || value === undefined
      if (empty(one) || empty(other)) return empty(one) === empty(other) ? 0 : empty(one) ? 1 : -1
      if (one === other) return 0
      /* A pair is compared as numbers only when both sides are numbers: a
         number beside a word has no numeric order, so it stays text. */
      const first = sqlNumber(one)
      const second = sqlNumber(other)
      let difference
      if (first !== null && second !== null) {
        /* Numerically equal but differently spelled (`"1.5"` against `"1.50"`)
           is a tie, so the rows keep the order they were stacked in. */
        if (first === second) return 0
        difference = first < second ? -1 : 1
      } else difference = String(one) < String(other) ? -1 : 1
      return descending ? -difference : difference
    }

    /**
     * Which rows to draw, in which order, and how many of the whole they are.
     *
     * `filter` is one needle for the whole table, matched against every cell the
     * row shows — the real columns and, when the caller drew one, the provenance
     * column as well. One box rather than one per column: a table wide enough to
     * want filtering is usually the one whose headers are already crowded, and a
     * box under every header pushed each column out to a third of the card width
     * to hold an empty field. A reader who wants a single column can sort by it
     * and read the run they came for.
     *
     * Filtering reads the cell as printed — `tableCell`, which says `NULL` — so
     * what the reader typed matches what the reader sees.
     *
     * `columns` are the real column names; the provenance column's key is the
     * bare word `source` and a real column's key is `c:<name>`, so a statement
     * that selects a column literally named `source` is still read as a column.
     */
    function sqlVisible(columns, rows, sourceIds, filter, sort) {
      const names = Array.isArray(columns) ? columns : []
      const body = Array.isArray(rows) ? rows : []
      const ids = Array.isArray(sourceIds) ? sourceIds : null
      const needle = String(filter === null || filter === undefined ? '' : filter).trim().toLowerCase()
      const indexOfColumn = (key) => names.findIndex((name) => `c:${name}` === key)
      const textAt = (at, key) => {
        if (key === 'source') return ids && at < ids.length ? String(ids[at]) : ''
        const column = indexOfColumn(key)
        return column < 0 ? '' : tableCell(body[at] && body[at][column])
      }
      const valueAt = (at, key) => {
        if (key === 'source') return ids ? ids[at] : null
        const column = indexOfColumn(key)
        return column < 0 ? null : body[at] && body[at][column]
      }
      /* Every cell of the row, in the order the table draws them, so the needle
         is compared against exactly what is on screen. */
      const textsOf = (at) =>
        (ids ? ['source'] : []).concat(names.map((name) => `c:${name}`)).map((key) => textAt(at, key).toLowerCase())
      const kept = body
        .map((row, at) => at)
        .filter((at) => needle === '' || textsOf(at).some((text) => text.includes(needle)))
      const order = sort && sort.key
        ? kept.slice().sort((one, other) => sqlCompare(valueAt(one, sort.key), valueAt(other, sort.key), sort.descending === true) || one - other)
        : kept
      return { order, shown: order.length }
    }

    /**
     * Whether the result table has been scrolled past one screen of rows.
     *
     * The back-to-top button floats out only after that much: below the first
     * screen the header is still right there and a floating button would be a
     * control for a trip the reader can make by looking up. `scrollTop` equals
     * `clientHeight` at exactly one scrolled screen, which is not yet past it.
     */
    function sqlTopVisible(scrollTop, viewHeight) {
      const top = Number(scrollTop)
      const view = Number(viewHeight)
      if (!Number.isFinite(top) || !Number.isFinite(view)) return false
      return top > view
    }

    /**
     * The tint each source wears, as `dbmcp-src-<n>` with n in 1..5.
     *
     * The index is the source's place in `result.sources`, so a source keeps the
     * same tint for the length of one answer and a table that gained or lost a
     * source in the tick boxes renumbers in a way the cards above already show.
     * Five aliases exist and no sixth hue does: the sixth source wraps to 1, and
     * since the id is printed beside the dot, a repeated colour still names the
     * source rather than standing in for it.
     */
    function sqlSourceTints(result) {
      const answers = result && Array.isArray(result.sources) ? result.sources : []
      const tints = {}
      answers.forEach((answer, at) => {
        const id = answer && answer.datasource ? String(answer.datasource.id || '') : ''
        if (id && !(id in tints)) tints[id] = (at % 5) + 1
      })
      return tints
    }

    /**
     * A plain table of strings, for the tables the SQL page draws.
     *
     * Every body cell goes through `tableCell` because a cell is whatever JSON
     * arrived: a number, a boolean, a null for a column the row did not fill.
     * Rendering the value itself would let a `null` cell vanish and shift the
     * row left, which is the one way a result table can lie about its own
     * columns. A header is not a cell but a column name, which `columns`
     * already holds as a string, so it prints through `label` — the key is
     * `c:<name>` or `source`, and `label` is what turns a key back into the
     * word over the column.
     *
     * The table sits in its own scrolling wrapper: a result is as wide as the
     * statement asked for, and a wide one would otherwise push its rightmost
     * columns off the panel edge instead of scrolling.
     */
    function DataTable(props) {
      /* A result table has to stay readable when it is taller and wider than the
         card. Its header sits in a clip that never scrolls up — the rows pass
         underneath it inside the scroller below — and the only sideways control
         is one scrollbar drawn between the two. The clip, the bar and the body
         are three scroll ports; these refs are what the handlers move together.
         `headWidths` is measured from the drawn body cells, so the header's
         columns cannot drift from the body's, and `gutter` is the width of the
         body's vertical scrollbar, reserved on the header clip so both clips
         end at the same pixel. `flow` sizes the bar's thumb to the whole table
         and is what the bar's inner spacer is drawn from. `lifted` is whether
         the reader has scrolled past one screen of rows, when the back-to-top
         button floats out. */
      const scrollRef = React.useRef(null)
      const headWrapRef = React.useRef(null)
      const barRef = React.useRef(null)
      const bodyRef = React.useRef(null)
      const [headWidths, setHeadWidths] = React.useState([])
      const [gutter, setGutter] = React.useState(0)
      const [flow, setFlow] = React.useState({ scroll: 0, view: 0 })
      const [lifted, setLifted] = React.useState(false)
      const measure = React.useCallback(() => {
        const scroller = scrollRef.current
        const table = bodyRef.current
        if (!scroller || !table) return
        const firstRow = table.querySelector ? table.querySelector('tbody > tr') : null
        const cells = firstRow ? Array.from(firstRow.children || []) : []
        const widths = cells.map((cell) => {
          const box = cell.getBoundingClientRect ? cell.getBoundingClientRect() : null
          return box ? Math.round(box.width * 100) / 100 : 0
        })
        setHeadWidths((prev) =>
          prev.length === widths.length && prev.every((width, at) => Math.abs(width - widths[at]) < 0.5) ? prev : widths,
        )
        const barWidth = Math.max(0, scroller.offsetWidth - scroller.clientWidth)
        setGutter((prev) => (prev === barWidth ? prev : barWidth))
        const total = table.scrollWidth || 0
        const viewWidth = scroller.clientWidth || 0
        setFlow((prev) => (prev.scroll === total && prev.view === viewWidth ? prev : { scroll: total, view: viewWidth }))
        const left = scroller.scrollLeft
        const headWrap = headWrapRef.current
        if (headWrap && headWrap.scrollLeft !== left) headWrap.scrollLeft = left
        if (barRef.current && barRef.current.scrollLeft !== left) barRef.current.scrollLeft = left
      }, [])
      React.useEffect(() => {
        measure()
      })
      const columns = Array.isArray(props.columns) ? props.columns : []
      const rows = Array.isArray(props.rows) ? props.rows : []
      const sourceIds = Array.isArray(props.sourceIds) ? props.sourceIds : null
      const sort = props.sort && typeof props.sort === 'object' ? props.sort : { key: '', descending: false }
      /* One needle for the whole table, not one field per column. `onFilter` is
         the only thing that turns it into a box: the per-source table, which is
         drawn for a reader who already knows what it holds, gets none. */
      const filter = props.filter === null || props.filter === undefined ? '' : String(props.filter)
      /* `DataTable` has two callers and only one of them sorts: the per-source
         table below draws the same component with no `t`, no `onSort` and no
         `onFilter`, and it must keep drawing a plain table. Defaulting these to
         `ignoreSql` would hand that caller boxes it has no wording for. */
      const t = typeof props.t === 'function' ? props.t : ignoreSql
      const onSort = typeof props.onSort === 'function' ? props.onSort : null
      const onFilter = typeof props.onFilter === 'function' ? props.onFilter : null
      /* The provenance column, when the caller draws one: its key is the bare
         word `source` and a real column's key is `c:<name>`, so a statement that
         selects a column literally named `source` is still read as a column
         rather than as the shard a row came from. */
      const keys = (sourceIds ? ['source'] : []).concat(columns.map((name) => `c:${name}`))
      const label = (key) => (key === 'source' ? props.sourceLabel || '' : key.slice(2))
      /* Three clicks per header, in this order: ascending, descending, and back
         to the order the rows were stacked in. The third click is why the sort
         is a key with a meaning rather than a flag: `key: ''` *is* the stacked
         order, so there is no fourth state to remember. */
      const cycle = (key) => {
        if (sort.key !== key) return { key, descending: false }
        if (sort.descending !== true) return { key, descending: true }
        return { key: '', descending: false }
      }
      const view = sqlVisible(columns, rows, sourceIds, filter, sort)
      /* All three ports follow each other. The bar is the one a reader drags,
         so it leads; the body's own sideways scroll is hidden but a trackpad
         can still move it, so it leads too. The header clip only ever follows. */
      const followHead = (left) => {
        const headWrap = headWrapRef.current
        if (headWrap && headWrap.scrollLeft !== left) headWrap.scrollLeft = left
      }
      const onBarScroll = () => {
        const bar = barRef.current
        if (!bar) return
        const left = bar.scrollLeft
        const scroller = scrollRef.current
        if (scroller && scroller.scrollLeft !== left) scroller.scrollLeft = left
        followHead(left)
      }
      const onBodyScroll = () => {
        const scroller = scrollRef.current
        if (!scroller) return
        const left = scroller.scrollLeft
        const bar = barRef.current
        if (bar && bar.scrollLeft !== left) bar.scrollLeft = left
        followHead(left)
        setLifted(sqlTopVisible(scroller.scrollTop, scroller.clientHeight))
      }
      const toTop = () => {
        const scroller = scrollRef.current
        if (scroller) {
          if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top: 0, behavior: 'smooth' })
          else scroller.scrollTop = 0
        }
        setLifted(false)
      }
      /* A mouse is not the only way to press a header. Keyboard readers reach the
         cell only when it is focusable and says it is a button, so those two
         props are conditional on the same thing the click is: a caller that
         passes no `onSort` still draws a plain, unfocusable table. */
      const headKeys = (key) => {
        if (!onSort) return {}
        return {
          tabIndex: 0,
          role: 'button',
          onKeyDown: (event) => {
            /* Enter and Space are what a button answers to; anything else is a
               key handler stealing an arrow from the reader. */
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onSort(cycle(key))
            }
          },
        }
      }
      /* `h` is `React.createElement`: extra children are extra arguments, never
         an array, so the label and the arrow are two more arguments of the same
         call. A header carries no box: the needle lives once, above the table. */
      const head = (key, pinned) =>
        h(
          'th',
          {
            key: `h-${key}`,
            className: 'dbmcp-sql-sort' + (pinned ? ' dbmcp-sql-pin' : ''),
            'aria-sort': sort.key === key ? (sort.descending ? 'descending' : 'ascending') : 'none',
            onClick: onSort ? () => onSort(cycle(key)) : undefined,
            ...headKeys(key),
          },
          label(key),
          sort.key === key ? h('span', { key: 'arrow', className: 'dbmcp-sql-arrow' }, sort.descending ? '▼' : '▲') : null,
        )
      /* The provenance cell is drawn only when the caller handed over the ids —
         only the merged table does — and its tint is the caller's own colour for
         that source rather than something this file invents. The dot is what
         carries the colour and the id sits beside it, so the cell still reads as
         a name for anyone who cannot tell the hues apart. A source the caller
         gave no usable tint for — missing, or not one of the five — falls back to
         the first colour rather than emitting a class naming a colour that does
         not exist. */
      const sourceCell = (at) => {
        const id = String(sourceIds[at] || '')
        const tints = props.sourceTints && typeof props.sourceTints === 'object' ? props.sourceTints : {}
        const num = tints[id]
        const tint = Number.isInteger(num) && num >= 1 && num <= 5 ? num : 1
        return h(
          'td',
          { key: 'source', className: 'dbmcp-sql-pin' },
          h('span', { className: `dbmcp-src-tag dbmcp-src-${tint}` }, h('span', { className: 'dbmcp-src-dot' }), id),
        )
      }
      const pinned = Boolean(sourceIds)
      const totalWidth = headWidths.reduce((sum, width) => sum + width, 0)
      return h(
        'div',
        { className: 'dbmcp-sql-tablewrap' },
        /* The one box for the whole table, above it and outside the scroller so
           a wide answer does not scroll its own search field out of reach. */
        onFilter
          ? h(
              'div',
              { className: 'dbmcp-inline dbmcp-sql-search' },
              h('input', {
                key: 'filter',
                className: 'dbmcp-input dbmcp-sql-filter',
                type: 'search',
                spellCheck: false,
                placeholder: t('sql.filterHint'),
                'aria-label': t('sql.filter'),
                value: filter,
                onChange: (event) => onFilter(event.target.value),
              }),
            )
          : null,
        /* A filter narrows what is on screen without touching what arrived, so
           the line says how much of the answer is still showing — the rows were
           not dropped, they are simply out of view. */
        view.shown !== rows.length
          ? h('p', { className: 'dbmcp-hint' }, fmt(t('sql.filtered'), { shown: view.shown, total: rows.length }))
          : null,
        /* The header, clipped to the body's viewport. The margin is exactly the
           width of the body's vertical scrollbar: without it the header clip is
           the full card wide while the body's view is the bar narrower, and the
           two would scroll different distances. */
        h(
          'div',
          {
            key: 'headwrap',
            className: 'dbmcp-sql-headwrap',
            ref: headWrapRef,
            style: gutter ? { marginRight: `${gutter}px` } : undefined,
          },
          h(
            'table',
            {
              className: 'dbmcp-sql-headtable',
              style: totalWidth ? { width: `${totalWidth}px` } : undefined,
            },
            headWidths.length
              ? h(
                  'colgroup',
                  null,
                  headWidths.map((width, at) => h('col', { key: `col-${at}`, style: { width: `${width}px` } })),
                )
              : null,
            h('thead', null, h('tr', null, keys.map((key, at) => head(key, pinned && at === 0)))),
          ),
        ),
        /* The one sideways control. Its spacer is as wide as the body table's
           scroll width, so the thumb spans the whole table and the native
           scrollbar draws itself below the header. The body's own x bar is
           hidden; whatever moves this bar moves the header and the rows too. */
        h(
          'div',
          {
            key: 'hscroll',
            className: 'dbmcp-sql-hscroll',
            ref: barRef,
            onScroll: onBarScroll,
            'aria-hidden': 'true',
          },
          h('div', {
            className: 'dbmcp-sql-hscroll-in',
            style: flow.scroll ? { width: `${Math.ceil(flow.scroll)}px` } : undefined,
          }),
        ),
        /* The rows, in the vertical scroller. `overflow-y: auto` is what puts a
           scrollbar in this box, and the header clip above reserves its width. */
        h(
          'div',
          {
            key: 'scroll',
            className: 'dbmcp-sql-scroll',
            ref: scrollRef,
            onScroll: onBodyScroll,
          },
          h(
            'table',
            { className: props.className, ref: bodyRef },
            h(
              'tbody',
              null,
              view.order.map((at) =>
                h(
                  'tr',
                  { key: `r-${at}` },
                  sourceIds ? sourceCell(at) : null,
                  columns.map((column, cellAt) => h('td', { key: `c-${cellAt}` }, tableCell(rows[at] && rows[at][cellAt]))),
                ),
              ),
            ),
          ),
        ),
        lifted
          ? h('button', { key: 'top', type: 'button', className: 'dbmcp-sql-top', onClick: toTop }, '↑ ' + t('sql.toTop'))
          : null,
      )
    }

    /**
     * The ticked sources that still exist, in the order they were ticked.
     *
     * The tick list is persisted, so a source deleted in another tab outlives
     * its own row and keeps being posted; the run then fails with `unknown
     * datasource`, a sentence about the page's own bookkeeping rather than
     * about anything the reader did. Dropping the stale id here lets the run
     * proceed on what is left, and a list that empties out is still refused by
     * the zero-target check — the right answer, since nothing was named.
     *
     * The stored list itself is never touched: only what travels is filtered,
     * because the ticks are the reader's own record of what they meant to
     * query. The ticked order is kept rather than the source order so the
     * fan-out happens in the order the reader chose.
     */
    function sqlTargetsFor(ticked, sources) {
      const live = new Set((Array.isArray(sources) ? sources : []).map((source) => String((source && source.id) || '')))
      return (Array.isArray(ticked) ? ticked : []).filter((id) => live.has(String(id)))
    }

    /**
     * A row count the reader typed, made safe for the wire.
     *
     * The box is bounded in the markup, but a number input still hands back
     * `''` for an empty box and whatever a paste put there, and `NaN` in the
     * request would be sent as `null` and mean "no cap" to the server. The
     * ceiling is the server's hard limit spelled out as a constant here: it is
     * not exposed to any client, and an install that lowered it will clamp
     * again on its side — the per-source row counts then show the difference.
     */
    function sqlRowCap(value) {
      const text = String(value === null || value === undefined ? '' : value).trim()
      if (text === '') return 2000
      const typed = Number(text)
      if (!Number.isFinite(typed)) return 2000
      return Math.min(2000, Math.max(1, Math.floor(typed)))
    }

    /**
     * The word the caret sits in, and what qualifies it.
     *
     * `word` is only the part before the caret: that is what is being typed and
     * what a candidate is matched against. `end` runs on to the end of the word,
     * because accepting a completion while the caret sits mid-word has to replace
     * the whole word or the tail survives (`sel|ect` becomes `selectect`, not
     * `select`). `qualifier` is the identifier before a dot, and the replacement
     * range deliberately starts after that dot: replacing `sm.` with `sm.id`
     * would turn it into `sm.sm.id`.
     */
    function sqlWordAt(text, caret) {
      const source = String(text === null || text === undefined ? '' : text)
      const at = Math.max(0, Math.min(source.length, Math.floor(Number(caret) || 0)))
      const wordChar = /[A-Za-z0-9_$]/
      let start = at
      while (start > 0 && wordChar.test(source[start - 1])) start -= 1
      let end = at
      while (end < source.length && wordChar.test(source[end])) end += 1
      let qualifier = ''
      if (start > 0 && source[start - 1] === '.') {
        let from = start - 1
        while (from > 0 && wordChar.test(source[from - 1])) from -= 1
        /* A quoted identifier keeps its spaces and reserved words: `"order".`
           is the same qualifier as `order.`, and `"my table".` names a table no
           bare word could spell. Scanning back to the opening quote keeps the
           two spellings pointing at one table. */
        if (from > 0 && source[from - 1] === '"') {
          const open = source.lastIndexOf('"', from - 2)
          if (open >= 0) from = open
        }
        qualifier = source.slice(from, start - 1).replace(/"/g, '')
      }
      return { word: source.slice(start, at), start, end, qualifier }
    }

    /**
     * The statement with its comments and quoted runs blanked to spaces.
     *
     * A hand-rolled scanner has no parser to tell a table from a word inside a
     * comment or a string, and it lies silently: `select 'from customer'` would
     * offer customer's columns in a statement that never mentions it. Replacing
     * every comment and quoted run with spaces keeps every offset the same while
     * making its contents unmatchable.
     */
    function sqlBlankLiterals(text) {
      const source = String(text || '')
      let out = ''
      let at = 0
      while (at < source.length) {
        const rest = source.slice(at)
        if (rest.startsWith('--')) {
          const line = source.indexOf('\n', at)
          const stop = line < 0 ? source.length : line
          out += ' '.repeat(stop - at)
          at = stop
          continue
        }
        if (rest.startsWith('/*')) {
          const close = source.indexOf('*/', at + 2)
          const stop = close < 0 ? source.length : close + 2
          out += ' '.repeat(stop - at)
          at = stop
          continue
        }
        if (source[at] === "'") {
          let stop = at + 1
          while (stop < source.length && source[stop] !== "'") stop += 1
          stop = Math.min(source.length, stop + 1)
          out += ' '.repeat(stop - at)
          at = stop
          continue
        }
        out += source[at]
        at += 1
      }
      return out
    }

    /* These words can follow a table name without naming it. */
    const SQL_NOT_AN_ALIAS = new Set(
      (
        'where on group order having limit offset join inner left right full cross union set values using ' +
        'and or not as by asc desc then else end when case from select insert update delete'
      ).split(' '),
    )
    /* The same words as a negative lookahead inside the pattern. Filtering the
       alias afterwards is too late: `from a join b` would match once as `a` plus
       alias `join`, swallow the word that opens the next table, and never see
       `b` at all. */
    const SQL_ALIAS_STOP = '(?!' + Array.from(SQL_NOT_AN_ALIAS).join('|') + '\\b)'

    /**
     * Which tables the statement names, as written.
     *
     * Nothing here is checked against a catalog: `from stock_` is a half-typed
     * word and must not become a table, and only `sqlResolvable` can tell the
     * difference.
     */
    function sqlScope(text) {
      const blanked = sqlBlankLiterals(text)
      const pattern = new RegExp(
        '\\b(from|join)\\s+([A-Za-z0-9_$."]+)(?:\\s+(?:as\\s+)?' + SQL_ALIAS_STOP + '(?:"([^"]+)"|([A-Za-z0-9_$]+)))?',
        'gi',
      )
      const found = []
      let match = pattern.exec(blanked)
      while (match) {
        const raw = String(match[2] || '').replace(/"/g, '')
        const name = raw.includes('.') ? raw.slice(raw.lastIndexOf('.') + 1) : raw
        const alias = String(match[3] || match[4] || '')
        const entry = { name, alias: SQL_NOT_AN_ALIAS.has(alias.toLowerCase()) ? '' : alias }
        /* A written schema (`from sales.orders`) is kept so resolution picks
           that schema's table when another schema holds a table of the same
           name. Statements without one keep the shape they always had. */
        if (raw.includes('.')) entry.schema = raw.slice(0, raw.lastIndexOf('.'))
        found.push(entry)
        match = pattern.exec(blanked)
      }
      return found
    }

    /* A cached table name is written the way its engine writes it: SQLite keeps
       `orders`, PostgreSQL-style engines `sales.orders`. A statement's scope
       names the table without its schema, so comparing whole names would make
       `from orders` resolve to nothing as soon as any source reports a schema. */
    function sqlBareTable(name) {
      const text = String(name === null || name === undefined ? '' : name)
      const dot = text.lastIndexOf('.')
      return dot < 0 ? text : text.slice(dot + 1)
    }

    /* The schema part of a cached name, or '' when it carries none. */
    function sqlTableOwner(name) {
      const text = String(name === null || name === undefined ? '' : name)
      const dot = text.lastIndexOf('.')
      return dot < 0 ? '' : text.slice(0, dot)
    }

    /**
     * The scope narrowed to the tables the catalog actually knows.
     *
     * This is the gate that keeps a half-typed word from becoming a column
     * request, so it runs before any fetch rather than inside one. Sources keep
     * the order the catalog lists them in.
     */
    function sqlResolvable(scope, catalog) {
      const sources = catalog && catalog.sources && typeof catalog.sources === 'object' ? catalog.sources : {}
      const ids = Object.keys(sources)
      if (!ids.length) return []
      const out = []
      for (const entry of Array.isArray(scope) ? scope : []) {
        const wanted = sqlBareTable((entry && entry.name) || '').toLowerCase()
        if (!wanted) continue
        const owner = String((entry && entry.schema) || '').toLowerCase()
        const named = (id) => {
          const tables = sources[id] && Array.isArray(sources[id].tables) ? sources[id].tables : []
          return tables.filter((table) => sqlBareTable((table && table.name) || '').toLowerCase() === wanted)
        }
        let holding = ids.filter((id) => named(id).length > 0)
        if (!holding.length) continue
        if (owner) {
          /* `from sales.orders` means that schema's table. When the catalog
             also knows `archive.orders`, taking the first bare match would
             read another table's columns. */
          const owned = holding.filter((id) =>
            named(id).some((table) => sqlTableOwner(table && table.name).toLowerCase() === owner),
          )
          if (owned.length) holding = owned
        }
        const spelled = (() => {
          for (const id of holding) {
            const tables = named(id)
            const hit =
              (owner && tables.find((table) => sqlTableOwner(table && table.name).toLowerCase() === owner)) || tables[0]
            if (hit) return String(hit.name)
          }
          return entry.name
        })()
        /* Two aliases of one table (`from stock_move a join stock_move b`) are
           two scope entries, not one: keying the merge by name alone would drop
           the second alias and with it every column completion for `b.`. */
        const alias = entry.alias || ''
        const known = out.find((item) => item.name === spelled && item.alias === alias)
        if (known) {
          for (const id of holding) if (!known.sources.includes(id)) known.sources.push(id)
          continue
        }
        out.push({ name: spelled, alias, sources: holding.slice() })
      }
      return out
    }

    /* The vocabulary a bare statement needs. Not every SQL word — a list nobody
       reads is worse than none — but enough that `select`/`from`/`where` never
       have to be spelled from memory. */
    const SQL_KEYWORDS = [
      'select', 'from', 'where', 'group by', 'order by', 'having', 'limit', 'offset',
      'join', 'inner join', 'left join', 'right join', 'full join', 'cross join', 'on', 'using',
      'as', 'and', 'or', 'not', 'null', 'is', 'in', 'like', 'between', 'distinct',
      'count', 'sum', 'avg', 'min', 'max', 'coalesce', 'cast',
      'union', 'union all', 'insert into', 'update', 'set', 'delete from', 'values',
      'case', 'when', 'then', 'else', 'end', 'asc', 'desc',
    ]

    function sqlRank(needle, name) {
      const wanted = String(needle || '').toLowerCase()
      const haystack = String(name || '').toLowerCase()
      if (!wanted) return 0
      if (haystack.startsWith(wanted)) return 0
      if (haystack.includes(wanted)) return 1
      return null
    }

    /* Everything the dropdown shows, decided without touching the network.
       Three questions, in this order: which table is the caret talking about,
       what can be offered for it, and what is still missing before it can be.
       The missing part comes back as `needs` so the page — the only thing here
       allowed to fetch — knows exactly what to ask for, and nothing asks for a
       table the catalogue has never heard of. */
    const SQL_SUGGEST_CAP = 12
    const SQL_KIND_ORDER = { column: 0, table: 1, keyword: 2 }

    /* The note a source with nothing cached adds to the list. The page fills a
       cold source itself, so the list has two cold-side states: one that says
       the read is in flight, and one that carries the reason it failed. */
    function sqlMissingNote(entry, id) {
      if (!entry || entry.missing !== true) return null
      if (entry.filling === true) return { kind: 'filling', source: id, table: '' }
      return { kind: 'cold', source: id, table: '', detail: typeof entry.error === 'string' ? entry.error : '' }
    }

    function sqlSuggest(input) {
      const text = String((input && input.text) || '')
      const caret = Math.max(0, Math.min(text.length, Number(input && input.caret) || 0))
      const catalog = (input && input.catalog) || null
      const columns = (input && input.columns) || {}
      const at = sqlWordAt(text, caret)
      const scope = sqlResolvable(sqlScope(text.slice(0, caret)), catalog)
      const sourcesOf = catalog && catalog.sources && typeof catalog.sources === 'object' ? catalog.sources : {}
      /* The table the caret is inside: the qualifier names it, and with no
         qualifier every table in scope shares the list. */
      const target = at.qualifier
        ? scope.find(
            (entry) =>
              entry.alias.toLowerCase() === at.qualifier.toLowerCase() ||
              entry.name.toLowerCase() === at.qualifier.toLowerCase() ||
              sqlBareTable(entry.name).toLowerCase() === at.qualifier.toLowerCase(),
          ) || null
        : null
      const tables = target ? [target] : at.qualifier ? [] : scope
      const items = []
      const notes = []
      const needs = []
      const seen = new Set()
      const push = (item) => {
        if (seen.has(item.kind + '\u0000' + item.name)) return
        seen.add(item.kind + '\u0000' + item.name)
        items.push(item)
      }
      if (tables.length) {
        for (const table of tables) {
          const perSource = []
          for (const id of table.sources) {
            const listed = sourcesOf[id] && Array.isArray(sourcesOf[id].tables) ? sourcesOf[id].tables : []
            const fromDisk = listed.find((entry) => String((entry && entry.name) || '') === table.name)
            const disk = fromDisk && fromDisk.columns && typeof fromDisk.columns === 'object' ? fromDisk.columns : null
            const key = id + '\u0000' + table.name
            const held = columns[key] || null
            if (held && held.error) {
              /* A failed refresh with usable columns on disk is not worth a red
                 line: the columns are there, and the reader is mid-sentence. */
              if (disk && Object.keys(disk).length) perSource.push({ id, columns: disk })
              else
                notes.push({
                  kind: 'error',
                  source: id,
                  table: table.name,
                  detail: typeof held.error === 'string' ? held.error : '',
                })
              continue
            }
            if (held && held.columns) {
              perSource.push({ id, columns: held.columns })
              continue
            }
            if (disk && Object.keys(disk).length) {
              perSource.push({ id, columns: disk })
              continue
            }
            if (held && held.loading) {
              notes.push({ kind: 'loading', source: id, table: table.name })
              continue
            }
            needs.push({ source: id, table: table.name })
            notes.push({ kind: 'loading', source: id, table: table.name })
          }
          for (const entry of perSource) {
            const held = entry.columns && typeof entry.columns === 'object' ? entry.columns : {}
            for (const name of Object.keys(held)) {
              const rank = sqlRank(at.word, name)
              if (rank === null) continue
              push({
                kind: 'column',
                name,
                detail: String(held[name] || ''),
                insert: at.qualifier ? name : table.alias ? table.alias + '.' + name : name,
                start: at.start,
                end: at.end,
                rank,
              })
            }
          }
        }
        /* After a dot only a column can follow: a qualified keyword is not a
           statement, and offering one is how a list stops being believed. */
        if (!at.qualifier) {
          for (const word of SQL_KEYWORDS) {
            const rank = sqlRank(at.word, word)
            if (rank === null) continue
            push({ kind: 'keyword', name: word, detail: '', insert: word, start: at.start, end: at.end, rank })
          }
        }
      } else if (!at.qualifier) {
        for (const id of Object.keys(sourcesOf)) {
          const listed = Array.isArray(sourcesOf[id] && sourcesOf[id].tables) ? sourcesOf[id].tables : []
          for (const entry of listed) {
            const name = String((entry && entry.name) || '')
            const rank = sqlRank(at.word, name)
            if (rank === null) continue
            push({ kind: 'table', name, detail: '', insert: name, start: at.start, end: at.end, rank })
          }
          const coldNote = sqlMissingNote(sourcesOf[id], id)
          if (coldNote) notes.push(coldNote)
          if (sourcesOf[id] && sourcesOf[id].truncated) notes.push({ kind: 'truncated', source: id, table: '' })
        }
        for (const word of SQL_KEYWORDS) {
          const rank = sqlRank(at.word, word)
          if (rank === null) continue
          push({ kind: 'keyword', name: word, detail: '', insert: word, start: at.start, end: at.end, rank })
        }
      } else {
        /* A dot after a name nothing in scope answers. Offering nothing is the
           right answer — a qualified keyword is not a statement, and a table
           name after a dot is not a column — but silence reads as a broken
           list when the reason is a source whose catalogue was never read. So
           the cold and cut-short notes still come, and only they: a mistyped
           alias on a warm catalogue stays quiet, because there the reader's
           word is the thing to fix, not the cache. */
        for (const id of Object.keys(sourcesOf)) {
          const coldNote = sqlMissingNote(sourcesOf[id], id)
          if (coldNote) notes.push(coldNote)
          if (sourcesOf[id] && sourcesOf[id].truncated) notes.push({ kind: 'truncated', source: id, table: '' })
        }
      }
      /* A table in two sources is one row that names both, exactly like
         the merged table's provenance column: the reader should not have to
         guess which shard a column came from, and two identical rows is a list
         that looks broken. `push` already collapsed the pair, so what is left
         is naming the sources on each row. */
      const folded = items
      for (const item of folded) {
        if (item.kind !== 'table') continue
        const holding = Object.keys(sourcesOf).filter((id) => {
          const listed = Array.isArray(sourcesOf[id] && sourcesOf[id].tables) ? sourcesOf[id].tables : []
          return listed.some((entry) => String((entry && entry.name) || '') === item.name)
        })
        item.detail = holding.join(', ')
      }
      /* Rank first, then kind, then name. Without the kind step a bare
         trailing space sorts alphabetically and fills all twelve rows with
         and/as/asc — the columns the reader wanted never make the cut. */
      folded.sort(
        (one, other) =>
          one.rank - other.rank ||
          SQL_KIND_ORDER[one.kind] - SQL_KIND_ORDER[other.kind] ||
          (one.name < other.name ? -1 : one.name > other.name ? 1 : 0),
      )
      const kept = folded.slice(0, SQL_SUGGEST_CAP).map(({ rank, ...rest }) => rest)
      const word = at.word
      const forced = input && input.forced === true
      const triggered =
        forced || word.length >= 1 || at.qualifier !== '' || (tables.length > 0 && /\s$/.test(text.slice(0, caret)))
      const open = triggered && (kept.length > 0 || notes.length > 0)
      return { open, items: kept, notes, needs, word, start: at.start, end: at.end }
    }

    /* Which ticked sources the page still owes a catalog read. An id with no
       entry has never been asked for; an entry carrying `missing` was asked and
       said it had nothing cached, so it is asked again only when something
       drops the entry — a retry, or a new tick. Written as a function because
       the effect's correctness rests on it: "has an entry" is not the same
       question as "has an answer", and reading the first one for the second
       left a failed source terminal until the page was reloaded. */
    function sqlCatalogWanted(ids, sources) {
      const list = Array.isArray(ids) ? ids : []
      const held = sources && typeof sources === 'object' ? sources : {}
      return list.filter((id) => {
        const entry = held[id]
        if (!entry) return true
        /* A fill in flight, or a fill that failed, is the page's own business:
           asking again on the next render would mean one request per frame for
           a source that cannot answer. A failure is retried by its button,
           which drops the entry. */
        return entry.missing === true && entry.filling !== true && !entry.error
      })
    }

    /* Two aliases of one table ask for one column list. Deduplicating here
       rather than in the effect keeps the rule next to the shape it is about —
       `needs` is a list of `{source, table}` pairs, and two of them naming the
       same table are one read. */
    function sqlNeedsUnique(needs) {
      const seen = new Set()
      const kept = []
      for (const need of Array.isArray(needs) ? needs : []) {
        const key = String((need && need.source) || '') + '\u0000' + String((need && need.table) || '')
        if (seen.has(key)) continue
        seen.add(key)
        kept.push(need)
      }
      return kept
    }

    /* What a describe reply is worth. The route answers 200 for a table it could
       not read, with `ok: false`, and `apiGet` only throws on a bad status — so
       a caller that reads `columns` without this rule caches "this table has no
       columns", which is the one answer that draws no note, offers no retry and
       stays wrong until the page is reloaded. A reply with no columns is a
       failure too: every table has at least one.
       The failure keeps whatever the server said, because the note has to be
       able to say *why* — "no such table" and "permission denied" are the same
       blank list and different things to do about it. */
    function sqlColumnRead(payload) {
      if (!payload || typeof payload !== 'object') return { error: true }
      if (payload.ok === false) return { error: payload.error || true }
      const columns = {}
      for (const entry of Array.isArray(payload.columns) ? payload.columns : []) {
        const name = String((entry && entry.name) || '')
        if (name) columns[name] = String((entry && entry.type) || '')
      }
      if (!Object.keys(columns).length) return { error: true }
      return { columns }
    }

    /* The two URLs the completion reads, built in one place so the paths can be
       checked without a browser: a `&` or a space in a source id would make the
       request name something else otherwise. */
    function sqlCatalogPath(ids) {
      const list = Array.isArray(ids) ? ids.filter(Boolean) : []
      return '/sql/catalog?datasources=' + list.map(encodeURIComponent).join(',')
    }

    function sqlColumnPath(source, table) {
      return '/schema?datasource=' + encodeURIComponent(String(source)) + '&table=' + encodeURIComponent(String(table))
    }

    /* The route that fills a cold source's table names. It is the Structure
       view's own list_tables call, which is what writes the catalog cache
       back; 2000 is the Host's table cap, so the fill covers every name the
       completion could ever show. */
    function sqlCatalogFillPath(id) {
      return '/schema?datasource=' + encodeURIComponent(String(id)) + '&limit=2000'
    }

    /* `/schema` answers 200 for a source it could not list (`ok: false`), the
       same way a describe does, so the rule lives here: an empty reply or one
       that did not say `ok: true` is a failure, and a failure keeps the
       server's own envelope so the note can say why. An `ok: true` with an
       empty table list is a real answer — a source can have no tables. */
    function sqlCatalogFillRead(payload) {
      if (!payload || typeof payload !== 'object') return { error: true }
      if (payload.ok === false) return { error: payload.error || true }
      if (payload.ok !== true) return { error: true }
      return { ok: true }
    }

    /* The four transitions of the completion's cache. Each is a function so the
       rules can be exercised without a browser: a read is opened at most once
       per table, a failure replaces nothing but error (a stale column list kept
       under it would outlive the failure that says the table unreadable), a
       catch marks every still-missing source so the effect stops asking, and a
       success is exactly the mapped columns. */
    function sqlColumnsOpening(current, key) {
      const held = current && typeof current === 'object' ? current : {}
      return held[key] ? held : { ...held, [key]: { loading: true } }
    }

    function sqlColumnError(current, key, text) {
      return { ...(current && typeof current === 'object' ? current : {}), [key]: { error: text } }
    }

    function sqlColumnLoaded(current, key, columns) {
      return { ...(current && typeof current === 'object' ? current : {}), [key]: { columns } }
    }

    function sqlCatalogFailed(current, wanted) {
      const next = { ...((current && current.sources) || {}) }
      for (const id of Array.isArray(wanted) ? wanted : []) if (!next[id]) next[id] = { tables: [], truncated: false, missing: true }
      return { sources: next }
    }

    /* Marking a fill in flight drops any stale failure, so the list says
       "reading" rather than repeating what went wrong last time. A source
       that was never asked starts from the empty missing entry. */
    function sqlCatalogFilling(current, ids) {
      const next = { ...((current && current.sources) || {}) }
      for (const id of Array.isArray(ids) ? ids : []) {
        const held = next[id] && typeof next[id] === 'object' ? next[id] : { tables: [], truncated: false, missing: true }
        const { error: _dropped, ...rest } = held
        next[id] = { ...rest, filling: true }
      }
      return { sources: next }
    }

    /* A fill that failed keeps the source cold — it still has no names to
       offer — and carries the reason the note prints. The entry stays out of
       `sqlCatalogWanted` until the reader presses retry. */
    function sqlCatalogFillFailed(current, ids, text) {
      const next = { ...((current && current.sources) || {}) }
      for (const id of Array.isArray(ids) ? ids : []) {
        next[id] = { tables: [], truncated: false, missing: true, error: String(text || '') }
      }
      return { sources: next }
    }

    /* Put the caret where an accepted completion ended, in the box itself.
       `offset` is `null` when nothing is pending, and the box is whatever the
       ref holds — `null` before the first paint. Both are ordinary states, so
       both return quietly; anything else is applied and reported back so the
       caller can drop its pending offset only once it was used. Feeding it a
       stub recorder is how this gets tested without a DOM. */
    function sqlApplyCaret(box, offset) {
      if (offset === null || offset === undefined) return false
      if (!box) return false
      const at = Math.max(0, Number(offset) || 0)
      if (typeof box.focus === 'function') box.focus()
      if (typeof box.setSelectionRange === 'function') box.setSelectionRange(at, at)
      return typeof box.setSelectionRange === 'function'
    }

    /* The candidate list. Presentational like its parent: which candidates
       exist, and which one is highlighted, are both props. It draws three
       kinds of row and only one of them can be chosen — a loading line, a
       failed line with a retry, and a note about a source with nothing cached
       are all things the reader needs to see and none of them is a thing to
       accept, so they sit outside the option list and the arrows step over
       them. */
    function SqlSuggest(props) {
      const t = props.t
      const items = Array.isArray(props.items) ? props.items : []
      const notes = Array.isArray(props.notes) ? props.notes : []
      const index = Number(props.index) || 0
      const onAccept = props.onAccept || ignoreSql
      const onRetry = props.onRetry || ignoreSql
      const onRetrySource = props.onRetrySource || ignoreSql
      /* The click lands on the list, which takes the focus out of the box, which
         closes the list — so the press is taken on `mousedown` and the default
         (the focus change) is cancelled. */
      const take = (item) => (event) => {
        if (event && event.preventDefault) event.preventDefault()
        onAccept(item)
      }
      return h(
        'div',
        { className: 'dbmcp-sql-suggest', role: 'presentation' },
        items.length
          ? h(
              'ul',
              { className: 'dbmcp-sql-suggest-list', role: 'listbox', 'aria-label': t('sql.suggestLabel') },
              items.map((item, at) =>
                h(
                  'li',
                  {
                    key: String(item.kind) + ':' + String(item.name) + ':' + String(at),
                    className: 'dbmcp-sql-suggest-item' + (at === index ? ' is-active' : ''),
                    role: 'option',
                    'aria-selected': at === index,
                    onMouseDown: take(item),
                  },
                  h('span', { className: 'dbmcp-sql-suggest-name' }, String(item.name)),
                  item.detail ? h('span', { className: 'dbmcp-hint' }, String(item.detail)) : null,
                ),
              ),
            )
          : null,
        notes.map((note, at) => {
          const key = String(note.kind) + ':' + String(note.source) + ':' + String(note.table) + ':' + String(at)
          if (note.kind === 'error')
            return h(
              'p',
              { key, className: 'dbmcp-hint dbmcp-edge-error dbmcp-sql-suggest-note' },
              fmt(t('sql.suggestError'), { source: String(note.source), table: String(note.table) }),
              /* Why, when the server said: "no such table" and "permission
                 denied" are both a blank column list and different things to do
                 about it. The sentence above names the table; this names the
                 reason. */
              note.detail ? h('span', { className: 'dbmcp-sql-suggest-why' }, String(note.detail)) : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small is-plain',
                  onMouseDown: (event) => {
                    if (event && event.preventDefault) event.preventDefault()
                    onRetry(String(note.source), String(note.table))
                  },
                },
                t('sql.suggestRetry'),
              ),
            )
          if (note.kind === 'cold')
            return h(
              'p',
              { key, className: 'dbmcp-hint dbmcp-sql-suggest-note' },
              fmt(t('sql.suggestCold'), { source: String(note.source) }),
              /* Why the fill failed, when the page knows: "connection timed
                 out" and "permission denied" are the same missing list and
                 different things to do about it. Same span the column note
                 uses, so the two reasons read alike. */
              note.detail ? h('span', { className: 'dbmcp-sql-suggest-why' }, String(note.detail)) : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small is-plain',
                  onMouseDown: (event) => {
                    if (event && event.preventDefault) event.preventDefault()
                    onRetrySource(String(note.source))
                  },
                },
                t('sql.suggestRetry'),
              ),
            )
          /* A source the page is filling right now. No button: the read is
             already in flight, and a retry pressed now would be a second read
             for the same answer. */
          if (note.kind === 'filling')
            return h(
              'p',
              { key, className: 'dbmcp-hint dbmcp-sql-suggest-note' },
              fmt(t('sql.suggestFilling'), { source: String(note.source) }),
            )
          if (note.kind === 'truncated')
            return h(
              'p',
              { key, className: 'dbmcp-hint dbmcp-sql-suggest-note' },
              fmt(t('sql.suggestTruncated'), { source: String(note.source) }),
            )
          return h(
            'p',
            { key, className: 'dbmcp-hint dbmcp-sql-suggest-note' },
            fmt(t('sql.suggestLoading'), { table: String(note.table) }),
          )
        }),
      )
    }

    /**
     * The one page in the panel that takes a written statement.
     *
     * Every other page here is a set of actions whose statements the server
     * builds; this one is a box, and it is the exception on purpose. The shape
     * of what can be sent is fixed even so: sources are ticked from the list
     * (never "all of them" by default — a first click that fanned a statement
     * across every registered source is the accident the tool's own rule about
     * naming sources exists to prevent), the statement is the only free text,
     * and the merge is the server's decision rather than something the page
     * assembles. So the page cannot grow into a query console by degrees: the
     * statement goes to one route, and the route hands it to one tool.
     *
     * The consent tick is drawn from how many sources are ticked and nothing
     * else. Reading the statement to guess whether it writes would mean the
     * control appears and vanishes mid-typing, and the server is the one that
     * decides whether a transaction is needed anyway — it ignores the flag when
     * it is not.
     *
     * Presentational by design: every value it draws arrives as a prop and it
     * keeps no state, so `renderSql` can own the remembering and the page can
     * still be rendered with a dictionary and a source list alone.
     */
    function SqlPanel(props) {
      const t = props.t
      const sources = Array.isArray(props.sources) ? props.sources : []
      const statement = typeof props.statement === 'string' ? props.statement : ''
      const ticked = Array.isArray(props.ticked) ? props.ticked : []
      const rowsText = String(props.rows === undefined || props.rows === null ? '2000' : props.rows)
      const consent = props.consent === true
      const busy = props.busy === true
      const result = props.result || null
      const error = props.error || null
      const onChange = props.onChange || ignoreSql
      const onRows = props.onRows || ignoreSql
      const onConsent = props.onConsent || ignoreSql
      const onTicked = props.onTicked || ignoreSql
      const onRun = props.onRun || ignoreSql
      /* The source list is the same grouped list as the Data sources page,
         folded by the same remembered group names. The picker owns none of
         that state: it receives the folded set and reports a toggle. */
      const collapsedGroups = Array.isArray(props.collapsed) ? props.collapsed.map((name) => String(name)) : []
      const onToggleGroup = props.onToggleGroup || ignoreSql
      /* The merged table's view state: which column orders it and what each
         filter box holds. Both are the reader's transient decision about an
         answer already on screen, so they arrive as props like everything else
         and the defaults keep a bare render (a dictionary and a source list)
         drawing a sortable, filterable table. */
      const sort = props.sort && typeof props.sort === 'object' ? props.sort : { key: '', descending: false }
      const filter = props.filter === null || props.filter === undefined ? '' : String(props.filter)
      const onSort = props.onSort || ignoreSql
      const onFilter = props.onFilter || ignoreSql
      /* Which source cards are folded shut. Like the sort and the filter this
         is a reading of the answer on screen, not a preference to remember: a
         new run brings new cards, and those arrive open. */
      const foldedCards = Array.isArray(props.foldedCards) ? props.foldedCards.map((id) => String(id)) : []
      const onToggleCard = props.onToggleCard || ignoreSql
      const setEveryCardFolded = props.onFoldAll || ignoreSql
      /* A needle over the source list itself, not over the rows. With sixteen
         sources the ticks that matter are three or four, and hunting them in a
         list the page cannot shrink is how the wrong one gets ticked. What the
         two tick buttons do follows the same rule: they act on the rows on
         screen, because a button called "Tick all" that quietly ticked a source
         the reader had filtered away would be a way to run somewhere unmeant. */
      const sourceQuery = props.sourceQuery === null || props.sourceQuery === undefined ? '' : String(props.sourceQuery)
      const onSourceQuery = props.onSourceQuery || ignoreSql
      const shownSources = sources.filter((source) => pickMatches(source, sourceQuery))
      const shownIds = shownSources.map((source) => source.id)
      const allShownTicked = shownIds.length > 0 && shownIds.every((id) => ticked.includes(id))
      const anyShownTicked = shownIds.some((id) => ticked.includes(id))
      /* The list folds too, and by its own rule: folded it keeps the rows that
         are ticked and drops the rest, so the reader ends up looking at exactly
         what the next run will touch while the tick buttons keep working over
         every source. It is one flag rather than a set of ids — the list is a
         view of a list, not a per-row decision like the cards. */
      /* A search narrows what the picker shows, so only groups with a visible
         row are drawn. The folded set is the page's, shared by group name. */
      const pickGroupNames = sourceGroupNames(shownSources, [])
      const pickSections = sourceGroupSections(shownSources, pickGroupNames, true)
      /* The completion arrives as data: which candidates, which is highlighted,
         and whether the list is open are all decided by the page. The panel
         only turns keys into those decisions, and it owns no state to do it. */
      const suggestItems = Array.isArray(props.suggestItems) ? props.suggestItems : []
      const suggestNotes = Array.isArray(props.suggestNotes) ? props.suggestNotes : []
      const suggestOpen = props.suggestOpen === true && (suggestItems.length > 0 || suggestNotes.length > 0)
      const suggestIndex = Math.max(0, Math.min(suggestItems.length - 1, Number(props.suggestIndex) || 0))
      const onCaret = props.onCaret || ignoreSql
      const onSuggestIndex = props.onSuggestIndex || ignoreSql
      const onDismiss = props.onDismiss || ignoreSql
      const onForce = props.onForce || ignoreSql
      const onAccept = props.onAccept || ignoreSql
      const onRetryColumns = props.onRetryColumns || ignoreSql
      const onRetrySource = props.onRetrySource || ignoreSql
      const reportCaret = (event) => {
        const target = event && event.target
        if (target && typeof target.selectionStart === 'number') onCaret(target.selectionStart)
      }
      const flip = (id) => {
        const next = ticked.includes(id) ? ticked.filter((item) => item !== id) : ticked.concat([id])
        onTicked(next)
      }
      /* A group checkbox is the same select-all switch as on the Data sources
         page, over the rows this section shows: a partial group becomes fully
         ticked, and a fully ticked group is cleared without touching any other
         group or a tick the search is hiding. */
      const togglePickGroup = (items) => {
        const ids = items.map((item) => item.id)
        const allTicked = ids.length > 0 && ids.every((id) => ticked.includes(id))
        onTicked(allTicked ? ticked.filter((id) => !ids.includes(id)) : [...new Set([...ticked, ...ids])])
      }
      /* Each row is the Data sources page's own card renderer, handed down
         already bound to this page's ticks. A bare render keeps a usable
         check-list without it. */
      const drawPickRow =
        typeof props.renderSourceRow === 'function'
          ? props.renderSourceRow
          : (source) =>
              h(SourceRow, {
                key: source.id,
                t,
                source,
                checked: ticked.includes(source.id),
                disabled: busy,
                onToggle: flip,
              })
      const answers = result && Array.isArray(result.sources) ? result.sources : []
      const merged = (result && result.merged) || null
      /* Provenance rides beside the rows, never inside them: `columns` and
         `rows` keep the shape the statement asked for. The column is drawn only
         when it can distinguish something — two or more distinct ids — because
         one id down every row says only what the single card above already
         said. */
      const rowSources = merged && Array.isArray(merged.rowSources) ? merged.rowSources : null
      const contributing = rowSources ? new Set(rowSources).size : 0
      const sourceIds = rowSources && contributing > 1 ? rowSources : null
      const sourceTints = sqlSourceTints(result)
      const skipped = result && result.mergeSkipped ? String(result.mergeSkipped) : ''
      /* A change that landed on some sources and not on others. Each card then
         tells its own truth — one succeeded, one failed — and that is precisely
         the state a reader is least able to reconstruct: the database is now
         half-updated, and no merged table exists to carry the `partial` pill
         that would say so. So it is said in one line, with both counts. Only
         for a change: a *read* that lost a source has a merged table, and that
         table's own pill already covers it. */
      const halfApplied =
        result && result.changed === true && result.partial === true
          ? {
              failed: Array.isArray(result.failed) ? result.failed.length : 0,
              total: answers.length,
            }
          : null
      /* The pair counts what could be folded, not what happens to be drawn right
         now. Counting cards alone meant the switch vanished in the two states a
         reader most wants it: before a run, and after a run that answered
         nothing — a page of five failures that says "no source answered" draws
         no cards, and the switch went with the cards it was supposed to fold.
         So the ticked sources stand in until the cards arrive, and the pair is
         drawn while either count is above one. */
      const cardIds = answers.map((entry, index) => String(((entry.datasource || {}).id) || index))
      /* Ticks are the reader's record of intent and can name a source the page no
         longer lists; `sqlTargetsFor` is the same filter the run uses, so the
         count here and the count that gets sent cannot disagree. */
      const foldTargets = cardIds.length > 1 ? cardIds.length : sqlTargetsFor(ticked, sources).length
      /* Nothing can be folded while nothing is drawn, so the two buttons are
         shown but hold: they say the page has a switch, and pressing it does not
         silently do nothing. */
      const foldIdle = cardIds.length === 0
      const everyFolded = cardIds.length > 0 && cardIds.every((id) => foldedCards.includes(id))
      const noneFolded = cardIds.every((id) => !foldedCards.includes(id))
      /* The switch is asked for twice, and the two asks are different things:
         the pair beside the sources folds the *list* down to the ticked rows,
         and the pair beside **Run** folds the answer blocks. Neither is a copy
         of the other, so each has its own state and its own words — a top pair
         that folded the answers left a reader who had collapsed the list
         wondering why the cards went with it. */
      const cardFoldButtons = () =>
        foldTargets > 1
          ? [
              h(
                'button',
                {
                  key: 'fold',
                  type: 'button',
                  className: 'dbmcp-btn is-small is-plain',
                  title: t('sql.foldCardsHint'),
                  disabled: foldIdle || everyFolded,
                  onClick: () => setEveryCardFolded(true),
                },
                t('sql.foldCards'),
              ),
              h(
                'button',
                {
                  key: 'unfold',
                  type: 'button',
                  className: 'dbmcp-btn is-small is-plain',
                  title: t('sql.unfoldCardsHint'),
                  disabled: foldIdle || noneFolded,
                  onClick: () => setEveryCardFolded(false),
                },
                t('sql.unfoldCards'),
              ),
            ]
          : []
      return h(
        Card,
        { title: t('sql.title') },
        h('p', { className: 'dbmcp-hint' }, t('sql.hint')),
        sources.length === 0
          ? h('p', { className: 'dbmcp-hint' }, t('sql.empty'))
          : h(
              'div',
              { className: 'dbmcp-cell' },
              h(
                'div',
                { className: 'dbmcp-inline' },
                h('span', { className: 'dbmcp-label' }, t('sql.sources')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small is-plain',
                    title: t('sql.pickAllHint'),
                    disabled: busy || shownIds.length === 0 || allShownTicked,
                    onClick: () => onTicked(ticked.concat(shownIds.filter((id) => !ticked.includes(id)))),
                  },
                  t('sql.pickAll'),
                ),
                anyShownTicked
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'dbmcp-btn is-small is-plain',
                        title: t('sql.pickNoneHint'),
                        disabled: busy,
                        onClick: () => onTicked(ticked.filter((id) => !shownIds.includes(id))),
                      },
                      t('sql.pickNone'),
                    )
                  : null,
              ),
              /* The box sits under the buttons and above the list, so what it
                 narrows is what comes after it. It arrives as a prop like the
                 rest of the page's reading state and is not remembered: a
                 filter left behind from last time is a list that lies about
                 being the whole registry. */
              h(
                'div',
                { className: 'dbmcp-inline dbmcp-sql-pick-search' },
                h('input', {
                  className: 'dbmcp-input dbmcp-sql-pick-find',
                  type: 'search',
                  spellCheck: false,
                  placeholder: t('sql.sourceFilterHint'),
                  'aria-label': t('sql.sourceFilter'),
                  value: sourceQuery,
                  disabled: busy,
                  onChange: (event) => onSourceQuery(event.target.value),
                }),
              ),
              shownSources.length === 0
                ? h('p', { className: 'dbmcp-hint' }, t('sql.sourceFilterEmpty'))
                : null,
              shownSources.length === 0
                ? null
                : h(SourceGroupList, {
                    t,
                    sections: pickSections,
                    collapsed: collapsedGroups,
                    onToggleGroup,
                    checkedIds: ticked,
                    onToggleGroupItems: togglePickGroup,
                    groupDisabled: busy,
                    renderItem: (source) => drawPickRow(source),
                    listClassName: 'dbmcp-list dbmcp-pick-list dbmcp-sql-pick-list',
                    headerClassName: 'dbmcp-group-head dbmcp-pick-group-head',
                    groupTools: props.groupTools || null,
                    dragIds: Array.isArray(props.dragIds) ? props.dragIds : [],
                    onDragEnd: props.onDragEnd,
                    onDropItems: props.onDropItems,
                  }),
            ),
        h(
          'label',
          { className: 'dbmcp-cell' },
          h('span', { className: 'dbmcp-label' }, t('sql.statement')),
          h(
            'div',
            { className: 'dbmcp-sql-box' },
            h('textarea', {
              className: 'dbmcp-input dbmcp-sql-text',
              /* The page's ref, passed down: the box has to be reachable from
                 where an accepted completion is applied. */
              ref: props.sqlBoxRef || undefined,
              value: statement,
              spellCheck: false,
              placeholder: t('sql.placeholder'),
              disabled: busy,
              onChange: (event) => {
                onChange(event.target.value)
                reportCaret(event)
              },
              onSelect: reportCaret,
              onClick: reportCaret,
              onKeyDown: (event) => {
                /* An IME is mid-word: its Enter commits a candidate, its arrows
                   pick one, and taking any of them would drop a table name into
                   a half-typed pinyin. Nothing below runs until it is done. */
                if (event.isComposing) return
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault()
                  onRun()
                  return
                }
                if (event.ctrlKey && event.key === ' ') {
                  event.preventDefault()
                  onForce()
                  return
                }
                if (!suggestOpen) return
                if (event.key === 'Escape') {
                  event.preventDefault()
                  onDismiss()
                  return
                }
                /* Only candidates are accepted, moved between and tabbed over: a
                   list that is open with nothing but a status line has nothing to
                   accept, so Enter keeps inserting a newline in the multi-line
                   box and Tab keeps indenting. */
                if (suggestItems.length === 0) return
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  const step = event.key === 'ArrowDown' ? 1 : -1
                  onSuggestIndex((suggestIndex + step + suggestItems.length) % suggestItems.length)
                  return
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  event.preventDefault()
                  onAccept(suggestItems[suggestIndex])
                }
              },
            }),
            suggestOpen
              ? h(SqlSuggest, {
                  t,
                  items: suggestItems,
                  notes: suggestNotes,
                  index: suggestIndex,
                  onAccept,
                  onRetry: onRetryColumns,
                  onRetrySource,
                })
              : null,
          ),
        ),
        h(
          'label',
          { className: 'dbmcp-cell' },
          h('span', { className: 'dbmcp-label' }, t('sql.maxRows')),
          h('input', {
            className: 'dbmcp-input',
            type: 'number',
            min: 1,
            max: 2000,
            step: 1,
            value: rowsText,
            disabled: busy,
            onChange: (event) => onRows(event.target.value),
          }),
          h('span', { className: 'dbmcp-hint' }, t('sql.maxRowsHint')),
        ),
        /* Two sources means two statements and no transaction to hold them
           together, so the tick is asked for exactly then — from the count,
           never from what was typed. */
        ticked.length > 1
          ? h(
              'label',
              { className: 'dbmcp-cell' },
              h(
                'span',
                { className: 'dbmcp-inline' },
                h('input', {
                  type: 'checkbox',
                  checked: consent,
                  disabled: busy,
                  'aria-label': t('sql.confirmNoTx'),
                  onChange: () => onConsent(!consent),
                }),
                h('span', { className: 'dbmcp-label' }, t('sql.confirmNoTx')),
              ),
              h('span', { className: 'dbmcp-hint' }, t('sql.confirmNoTxHint')),
            )
          : null,
        h(
          'div',
          { className: 'dbmcp-inline' },
          h(
            'button',
            {
              type: 'button',
              className: 'dbmcp-btn is-primary dbmcp-sql-run',
              title: t('sql.runKeyHint'),
              disabled: busy || ticked.length === 0,
              onClick: () => onRun(),
            },
            h('span', null, busy ? t('sql.running') : t('sql.run')),
            busy ? null : h('kbd', { className: 'dbmcp-kbd' }, t('sql.runKey')),
          ),
          ...cardFoldButtons(),
        ),
        error ? h('p', { className: 'dbmcp-hint dbmcp-edge-error' }, String(error)) : null,
        answers.length > 0
          ? h(
              'div',
              { className: 'dbmcp-cell' },
              answers.map((entry, index) => {
                const cardId = String(((entry.datasource || {}).id) || index)
                return h(SqlSourceAnswer, {
                  key: cardId,
                  t,
                  entry,
                  ownRows: !merged,
                  folded: foldedCards.includes(cardId),
                  onToggle: onToggleCard,
                })
              }),
            )
          : null,
        halfApplied
          ? h(
              'p',
              { className: 'dbmcp-hint dbmcp-edge-error' },
              fmt(t('sql.halfApplied'), { failed: halfApplied.failed, total: halfApplied.total }),
            )
          : null,
        merged
          ? h(
              'div',
              { className: 'dbmcp-cell' },
              h(
                'div',
                { className: 'dbmcp-inline' },
                h('span', { className: 'dbmcp-label' }, t('sql.merged')),
                h('span', { className: 'dbmcp-pill' }, fmt(t('audit.rows'), { n: merged.rowCount || 0 })),
                /* The pill counts what is in the table; when the merge cut rows
                   on the way in, the sentence beside it says how much of the
                   answer the table is. Without it a reader sees a count that
                   silently disagrees with the source cards above. */
                merged.truncated
                  ? h('span', { className: 'dbmcp-hint', key: 'total' }, fmt(t('sql.totalRows'), { n: merged.stackedTotal }))
                  : null,
                merged.partial ? h('span', { className: 'dbmcp-pill' }, t('sql.partial')) : null,
              ),
              h(DataTable, {
                className: 'dbmcp-sql-table',
                columns: merged.columns,
                rows: merged.rows,
                sourceIds,
                sourceLabel: t('sql.source'),
                sourceTints,
                sort,
                filter,
                onSort,
                onFilter,
                t,
              }),
            )
          : null,
        /* Where the merged table would be, the reason there is none: a change
           has no rows to stack, and two sources that answered with different
           columns have nothing to stack them by. */
        !merged && skipped
          ? h(
              'div',
              { className: 'dbmcp-cell' },
              h('span', { className: 'dbmcp-label' }, t('sql.skipped')),
              h('p', { className: 'dbmcp-hint' }, skipped),
            )
          : null,
      )
    }

    /**
     * A track switch, for the one setting on a source row that can be flipped.
     *
     * The row used to carry a line of identical bordered pills, and the only
     * clickable one was a status word among status words: nothing said where to
     * press until the pointer happened to rest on it. A track reads as something
     * to operate before it is touched, and the state word stays beside it so the
     * direction is spelled out rather than inferred from the knob's position.
     */
    function Switch(props) {
      const on = props.checked === true
      return h(
        'button',
        {
          type: 'button',
          className: 'dbmcp-switch' + (on ? ' is-on' : ''),
          role: 'switch',
          'aria-checked': on ? 'true' : 'false',
          title: props.title || undefined,
          disabled: props.disabled === true,
          onClick: (event) => {
            event.stopPropagation()
            if (props.disabled === true) return
            props.onChange(!on)
          },
        },
        h(
          'span',
          { className: 'dbmcp-switch-track', 'aria-hidden': 'true' },
          h('span', { className: 'dbmcp-switch-knob' }),
        ),
        props.label == null ? null : h('span', null, props.label),
      )
    }

    /**
     * A typed word before a control that widens what this server may do.
     *
     * Three actions widen it: turning global writes on, clearing a source's
     * read-only flag, and allowing DDL on a source. The command line asks for
     * the same words (`dsh-db-mcp allow-write`, `read-only <id> off`,
     * `allow-ddl <id> on`), so the two front ends agree on what is being asked.
     *
     * This is an accident guard, not a security boundary: the page and the
     * server run as the same user, and anything that user can run can post the
     * same request. It is here so that a stray click cannot open a database for
     * writes, and so the click has to be deliberate twice over.
     */
    function DangerConfirm(props) {
      const t = props.t
      const [typed, setTyped] = React.useState('')
      const matches = typed.trim() === props.word
      return h(
        'div',
        { className: 'dbmcp-danger', role: 'group', 'aria-label': props.title },
        h('div', { className: 'dbmcp-danger-head' }, props.title),
        (props.lines || []).map((line, index) => h('p', { key: index, className: 'dbmcp-hint' }, line)),
        h(
          'label',
          { className: 'dbmcp-danger-word' },
          h('span', { className: 'dbmcp-hint' }, fmt(t('danger.word'), { word: props.word })),
          h('input', {
            className: 'dbmcp-input',
            value: typed,
            autoFocus: true,
            spellCheck: false,
            autoComplete: 'off',
            onChange: (event) => setTyped(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && matches) props.onConfirm()
              if (event.key === 'Escape') props.onCancel()
            },
          }),
        ),
        h(
          'div',
          { className: 'dbmcp-danger-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'dbmcp-btn is-danger',
              disabled: !matches || props.busy === true,
              onClick: () => props.onConfirm(),
            },
            t('danger.confirm'),
          ),
          h('button', { type: 'button', className: 'dbmcp-btn is-plain', onClick: () => props.onCancel() }, t('danger.cancel')),
        ),
      )
    }

    /**
     * The `readOnly` value to POST when the row's writable switch is clicked.
     *
     * The switch is checked when the source is writable (`readOnly === false`),
     * but the API takes a `readOnly` flag, so the two move in opposite
     * directions: a click must send the opposite of the stored value. 0.9.9
     * shipped the un-inverted value, which re-posted the state already stored —
     * the banner said "is read-only now" and the switch looked dead. Kept here
     * as a pure function so the inversion is pinned by a unit test.
     */
    function nextReadOnly(source) {
      // A read-only source (true) POSTs false; a writable one (false) POSTs true.
      return source.readOnly === false
    }

    /**
     * Every door this page has that hands a database over.
     *
     * Written as data, not as a comment, because a comment cannot be tested and
     * this list has already been wrong once: the bulk "make writable" button
     * cleared read-only on a whole selection with no word, while the single-row
     * switch right next to it asked. Each entry names the door, what it grants,
     * and the word the operator has to type. `askDanger` refuses any kind that
     * is not in here, so a new door cannot appear without being listed — and the
     * offline tests enumerate this array instead of trusting the wording.
     *
     * Doors that NARROW power (read-only on, DDL off, deleting a source) are
     * deliberately absent: they run on the click, because the safe direction
     * does not need an accident guard.
     */
    const POWER_DOORS = Object.freeze([
      { id: 'write', grants: 'every source becomes writable', word: 'allow-write' },
      { id: 'read-only', grants: 'one source becomes writable', word: 'the source id' },
      { id: 'allow-ddl', grants: 'one source may run DDL', word: 'the source id' },
      { id: 'form-read-only', grants: 'a saved source becomes writable', word: 'the source id' },
      { id: 'form-ddl', grants: 'a saved source may run DDL', word: 'the source id' },
      /* Reusing an identifier on the "new source" page is an edit in disguise:
         the server keys sources by id, so saving there replaces whatever already
         has that id. That is not a fresh source, so it is asked about by word. */
      { id: 'form-overwrite', grants: 'an existing source is replaced, type and all', word: 'the source id' },
      { id: 'bulk-read-only', grants: 'a whole selection becomes writable', word: 'writable' },
    ])

    /**
     * Look a door up, or refuse to ask at all.
     *
     * A door that is not in POWER_DOORS cannot raise a prompt, so forgetting to
     * list one is a visible failure rather than a silent widening. The check
     * throws instead of warning because a missing entry means the guard and the
     * list disagree about how many doors this page has, and there is no safe
     * guess about which one is right.
     */
    function powerDoor(id) {
      const door = POWER_DOORS.find((item) => item.id === id)
      if (!door) throw new Error(`unlisted power door: ${String(id)}`)
      return door
    }

    function TextInput(props) {
      return h('input', {
        className: 'dbmcp-input' + (props.invalid ? ' is-invalid' : ''),
        type: props.type || 'text',
        value: props.value == null ? '' : props.value,
        placeholder: props.placeholder || '',
        autoComplete: props.autoComplete || 'off',
        autoFocus: props.autoFocus === true,
        spellCheck: false,
        disabled: props.disabled === true,
        title: props.title || undefined,
        'aria-invalid': props.invalid ? 'true' : undefined,
        onChange: (event) => props.onChange(event.target.value),
        onKeyDown: props.onKeyDown || undefined,
      })
    }

    function stripQuotes(value) {
      return String(value == null ? '' : value).trim().replace(/^["']|["']$/g, '')
    }

    function slugId(value) {
      return String(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32)
    }

    function baseConfig(kind) {
      return {
        file: '',
        host: kind === 'sqlite' ? '' : 'localhost',
        port: DEFAULT_PORTS[kind] || '',
        database: '',
        user: '',
        schema: '',
        serviceName: '',
        sid: '',
        charset: kind === 'mysql' ? 'utf8mb4' : '',
        sslMode: '',
      }
    }

    function fileStem(file) {
      const name = String(file || '').split(/[\\/]/).pop() || ''
      return name.replace(/\.(db|sqlite3?|db3)$/i, '')
    }

    function decodePart(value) {
      try {
        return decodeURIComponent(value || '')
      } catch (error) {
        return String(value || '')
      }
    }

    function parseQueryString(search) {
      const out = {}
      const text = String(search || '').replace(/^\?/, '')
      if (!text) return out
      text.split('&').forEach((pair) => {
        if (!pair) return
        const index = pair.indexOf('=')
        const key = decodePart(index < 0 ? pair : pair.slice(0, index)).trim().toLowerCase()
        if (!key) return
        out[key] = index < 0 ? '' : decodePart(pair.slice(index + 1))
      })
      return out
    }

    function fromUrl(kind, body) {
      // `new URL` reads `#` and `?` inside a password as fragment and query
      // markers, and rejects a comma-separated node list, so the string is
      // split by hand: credentials up to the last `@`, then the node list up to
      // the first `/`, then the path, then the query.
      let rest = body.startsWith('//') ? body.slice(2) : body
      const infoAt = rest.lastIndexOf('@')
      let info = ''
      if (infoAt >= 0) {
        info = rest.slice(0, infoAt)
        rest = rest.slice(infoAt + 1)
      }
      const slash = rest.indexOf('/')
      const authority = slash >= 0 ? rest.slice(0, slash) : rest
      const tail = slash >= 0 ? rest.slice(slash) : ''
      const mark = tail.indexOf('?')
      const path = mark >= 0 ? tail.slice(0, mark) : tail
      const query = parseQueryString(mark >= 0 ? tail.slice(mark) : '')
      const database = decodePart(path.replace(/^\/+/, ''))

      const nodes = authority
        .split(',')
        .map((piece) => /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(piece.trim()))
        .filter(Boolean)
        .map((match) => ({
          host: match[1].replace(/^\[|\]$/g, ''),
          port: match[2] ? Number(match[2]) : null,
        }))
      if (!nodes.length) return { ok: false, code: 'url' }
      /* `h1,h2,h3:30100` is how these DSNs are usually written: the port is
         given once, on the last node, and means the whole cluster. Leaving the
         other nodes on the default port would probe 5432 on a cluster that
         listens on 30100, so a single declared port is applied to every node. */
      const declaredPorts = [...new Set(nodes.filter((node) => node.port).map((node) => node.port))]
      if (declaredPorts.length === 1) {
        for (const node of nodes) if (!node.port) node.port = declaredPorts[0]
      }

      const config = baseConfig(kind)
      config.host = nodes[0].host
      // Form fields hold strings; the node list keeps numbers for the driver.
      config.port = nodes[0].port ? String(nodes[0].port) : DEFAULT_PORTS[kind] || ''
      if (nodes.length > 1) {
        config.hosts = nodes.map((node) => ({ host: node.host, port: node.port || Number(config.port) || null }))
        config.host = nodes.map((node) => node.host).join(',')
      }
      const colon = info.indexOf(':')
      config.user = decodePart(colon >= 0 ? info.slice(0, colon) : info) || query.user || query.username || ''
      if (kind === 'oracle') {
        config.serviceName = database || query.servicename || query.service || ''
        config.sid = query.sid || ''
      } else {
        config.database = database || query.database || query.dbname || ''
      }
      if (query.sslmode) config.sslMode = query.sslmode
      // MySQL-family URLs spell TLS `useSSL=true|false` instead of `sslmode`.
      if (!config.sslMode && query.usessl) {
        const wanted = String(query.usessl).toLowerCase()
        if (wanted === 'false' || wanted === '0' || wanted === 'no') config.sslMode = 'disable'
        else if (wanted === 'true' || wanted === '1' || wanted === 'yes') config.sslMode = 'preferred'
      }
      if (query.charset || query.characterencoding) config.charset = query.charset || query.characterencoding
      if (query.schema || query.currentschema || query.searchpath) {
        config.schema = query.schema || query.currentschema || query.searchpath
      }
      // The password stays raw here; `canonicalUrl` never renders it back.
      const password = colon >= 0 ? decodePart(info.slice(colon + 1)) : ''
      const name = kind === 'oracle' ? config.serviceName || config.sid : config.database || config.host
      return { ok: true, kind, config, password, name: name || kind }
    }

    function parseTns(text) {
      const config = baseConfig('oracle')
      /**
       * `DESCRIPTION_LIST` wraps `ADDRESS_LIST` wraps `ADDRESS`, so the values are
       * found by scanning for the named parameter instead of matching a shape.
       * Quotes are optional in TNS, and `PORT` may sit next to its `HOST`.
       */
      const param = (name) => {
        const match = new RegExp(`\\(\\s*${name}\\s*=\\s*([^()]+?)\\s*\\)`, 'i').exec(text)
        return match ? stripQuotes(match[1].trim()) : ''
      }
      config.host = param('HOST') || 'localhost'
      config.port = param('PORT') || '1521'
      config.serviceName = param('SERVICE_NAME')
      config.sid = param('SID')
      if (!config.serviceName && !config.sid) return { ok: false, code: 'tns' }
      return { ok: true, kind: 'oracle', config, password: '', name: config.serviceName || config.sid }
    }

    function parseOracleThin(text) {
      const body = String(text || '').replace(/^@/, '').trim()
      const config = baseConfig('oracle')
      if (body.startsWith('//')) {
        const match = /^\/\/([^/:]+)(?::(\d+))?\/(.+)$/.exec(body)
        if (!match) return { ok: false, code: 'url' }
        config.host = match[1]
        config.port = match[2] || '1521'
        config.serviceName = match[3].split(/[?#]/)[0]
      } else {
        const match = /^([^:]+)(?::(\d+))?:(.+)$/.exec(body)
        if (!match) return { ok: false, code: 'url' }
        config.host = match[1]
        config.port = match[2] || '1521'
        const target = match[3].split(/[?#]/)[0]
        if (target.includes('/') || target.includes('.')) config.serviceName = target
        else config.sid = target
      }
      if (!config.serviceName && !config.sid) return { ok: false, code: 'url' }
      return { ok: true, kind: 'oracle', config, password: '', name: config.serviceName || config.sid }
    }

    function parseSqliteFile(text) {
      let file = stripQuotes(String(text || '').replace(/^file:/i, ''))
      if (/^\/+[A-Za-z]:/.test(file)) file = file.replace(/^\/+/, '')
      else if (/^\/{2,}/.test(file)) file = '/' + file.replace(/^\/+/, '')
      if (!file || file === '/') return { ok: false, code: 'file' }
      const config = baseConfig('sqlite')
      config.file = file
      return { ok: true, kind: 'sqlite', config, password: '', name: fileStem(file) || 'sqlite' }
    }

    /**
     * Which engine a JDBC URL family addresses. Vendor drivers prefix the name
     * (`tdsql-mysql`), and the prefix decides the engine, not the exact word:
     * anything mentioning mysql or mariadb is MySQL, anything mentioning
     * postgres or openGauss/gauss is that engine.
     */
    function jdbcKind(family) {
      const name = String(family || '').toLowerCase()
      if (!name) return null
      if (name.includes('mysql') || name.includes('mariadb') || name.includes('tdsql')) return 'mysql'
      if (name.includes('opengauss') || name.includes('gauss')) return 'gauss'
      if (name.includes('postgres') || name.includes('psql')) return 'postgres'
      if (name.includes('oracle')) return 'oracle'
      if (name === 'dm' || name === 'dameng' || name.startsWith('dm8') || name.includes('dameng')) return 'dameng'
      if (name.includes('sqlite')) return 'sqlite'
      return null
    }

    /**
     * Accepts a DSN, a JDBC URL, an Oracle TNS descriptor, or a SQLite file path.
     * Returns { ok, kind, config, password, name } so the form can fill itself.
     */
    function parseConnectionText(input) {
      const raw = stripQuotes(input)
      if (!raw) return { ok: false, code: 'empty' }
      if (/^\(\s*DESCRIPTION/i.test(raw)) return parseTns(raw)

      const lower = raw.toLowerCase()
      if (lower.startsWith('jdbc:')) {
        const rest = raw.slice(5)
        const restLower = rest.toLowerCase()
        if (restLower.startsWith('sqlite:')) return parseSqliteFile(rest.slice('sqlite:'.length))
        if (restLower.startsWith('oracle:thin:@')) {
          const body = rest.slice('oracle:thin:@'.length)
          return /^\s*\(/.test(body) ? parseTns(body) : parseOracleThin(body)
        }
        if (restLower.startsWith('postgresql://')) return fromUrl('postgres', rest.slice('postgresql:'.length))
        if (restLower.startsWith('opengauss://')) return fromUrl('gauss', rest.slice('opengauss:'.length))
        if (restLower.startsWith('gaussdb://')) return fromUrl('gauss', rest.slice('gaussdb:'.length))
        if (restLower.startsWith('mysql://')) return fromUrl('mysql', rest.slice('mysql:'.length))
        if (restLower.startsWith('mariadb://')) return fromUrl('mysql', rest.slice('mariadb:'.length))
        if (restLower.startsWith('dm://')) return fromUrl('dameng', rest.slice('dm:'.length))
        /* TDSQL and a few other vendor drivers put a flavour word between the
           database and the `//` (`jdbc:tdsql-mysql:direct://h1:1,h2:2/db`). The
           family, not that word, says which engine the URL addresses. */
        const routed = /^([a-z][a-z0-9-]*)(?::[a-z][a-z0-9-]*)?:\/\/(.*)$/i.exec(rest)
        if (routed) {
          const family = jdbcKind(routed[1])
          if (family) return fromUrl(family, '//' + routed[2])
        }
        return { ok: false, code: 'jdbc' }
      }

      const scheme = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(raw)
      if (scheme) {
        const name = scheme[1].toLowerCase()
        const body = '//' + scheme[2]
        if (name === 'sqlite' || name === 'sqlite3' || name === 'file') return parseSqliteFile(body.slice(2))
        if (name === 'oracle') return fromUrl('oracle', body)
        if (name === 'postgres' || name === 'postgresql' || name === 'psql') return fromUrl('postgres', body)
        if (name === 'opengauss' || name === 'gaussdb' || name === 'gauss') return fromUrl('gauss', body)
        if (name === 'mysql' || name === 'mariadb') return fromUrl('mysql', body)
        if (name === 'dameng' || name === 'dm') return fromUrl('dameng', body)
        return { ok: false, code: 'scheme' }
      }

      /* The same vendor form without the `jdbc:` prefix
         (`tdsql-mysql:direct://h1:1,h2:2/db`). A plain `host:port:sid` does not
         reach this: its first segment contains no `:` before a dot-free word. */
      const routed = /^([a-z][a-z0-9-]*)(?::[a-z][a-z0-9-]*)?:(?:\/\/)(.*)$/i.exec(raw)
      const routedKind = routed ? jdbcKind(routed[1]) : null
      if (routedKind) return fromUrl(routedKind, '//' + routed[2])

      if (/^@?\s*\(/.test(raw)) return parseTns(raw)
      if (raw.startsWith('@') || /^[\w.-]+:\d{2,5}[:/]/.test(raw)) return parseOracleThin(raw)
      if (!raw.includes('://') && /\.(db|sqlite3?|db3)$/i.test(raw)) return parseSqliteFile(raw)
      if (/^([a-z]:[\\/]|\\\\|\/)/i.test(raw)) return parseSqliteFile(raw)
      return { ok: false, code: 'unrecognized' }
    }

    /** Append -2, -3, ... until the id is free; the registry requires unique ids. */
    function uniqueId(base, taken) {
      const seed = slugId(base) || 'source'
      const used = new Set((taken || []).map((value) => String(value || '').toLowerCase()))
      if (!used.has(seed)) return seed
      for (let index = 2; index < 100; index += 1) {
        const candidate = `${seed.slice(0, 28)}-${index}`
        if (!used.has(candidate)) return candidate
      }
      return seed
    }

    function formatUptime(ms) {
      const total = Math.max(0, Math.floor((ms || 0) / 1000))
      if (total < 60) return `${total}s`
      const minutes = Math.floor(total / 60)
      if (minutes < 60) return `${minutes}m`
      const hours = Math.floor(minutes / 60)
      return `${hours}h ${minutes % 60}m`
    }

    /** Tool descriptions run to several paragraphs; a list row shows the first sentence. */
    function firstLine(value) {
      const text = String(value || '').replace(/\s+/g, ' ').trim()
      if (!text) return ''
      const stop = text.search(/[.!?]\s/)
      const head = stop > 20 ? text.slice(0, stop + 1) : text
      return head.length > 140 ? `${head.slice(0, 137)}…` : head
    }

    /** UTC offset of the viewer's clock, e.g. "UTC+08:00". */
    function zoneLabel() {
      const offset = -new Date().getTimezoneOffset()
      const sign = offset >= 0 ? '+' : '-'
      const abs = Math.abs(offset)
      const pad = (part) => String(part).padStart(2, '0')
      return `UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
    }

    /**
     * The audit log keeps UTC ISO stamps so the file stays comparable across
     * machines; the panel shows them on the viewer's clock instead. Rows can span
     * days and weeks, so the date travels with the time.
     */
    function localClock(value) {
      const text = String(value || '')
      const at = Date.parse(text)
      if (!Number.isFinite(at)) {
        // A stamp we cannot parse is still worth showing: an ISO string keeps its
        // date and time, anything else is printed as it came.
        return text.length >= 19 ? text.slice(0, 19).replace('T', ' ') : text
      }
      const date = new Date(at)
      const pad = (part) => String(part).padStart(2, '0')
      const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    /** Full local timestamp with the zone, used as the hover title of an audit row. */
    function localStamp(value) {
      const at = Date.parse(String(value || ''))
      if (!Number.isFinite(at)) return String(value || '')
      return `${localClock(value)} ${zoneLabel()}`
    }

    /* One place builds the audit query string, so the four parameters cannot
       disagree about how they are spelled. An empty filter is omitted, never
       sent as "" — the Host treats a blank search as no search at all. */
    function auditParams(state, offset, limit) {
      const params = new URLSearchParams()
      params.set('limit', String(limit))
      params.set('offset', String(offset))
      if (state.query) params.set('query', state.query)
      if (state.outcome) params.set('outcome', state.outcome)
      if (state.client) params.set('client', state.client)
      return params.toString()
    }

    /* The numbered strip a reader expects on any list longer than a handful of
       pages: the first and last page always, one page either side of the one on
       screen, and an ellipsis for the rest. A single missing page is drawn as
       that page, because an ellipsis that hides exactly one number turns one
       click into two and teaches nothing. `direction` rides on the gap so the
       markup can jump without re-deriving which side of the window it sits on. */
    function auditPageItems(page, pages) {
      const shown = []
      const push = (n) => shown.push({ kind: 'page', page: n })
      if (pages <= 1) {
        push(1)
        return shown
      }
      // Seven or fewer pages need no folding: the whole range fits in one row.
      if (pages <= 7) {
        for (let n = 1; n <= pages; n += 1) push(n)
        return shown
      }
      const start = Math.max(2, page - 1)
      const end = Math.min(pages - 1, page + 1)
      push(1)
      if (start > 3) shown.push({ kind: 'gap', direction: -1 })
      else for (let n = 2; n < start; n += 1) push(n)
      for (let n = start; n <= end; n += 1) push(n)
      if (end < pages - 2) shown.push({ kind: 'gap', direction: 1 })
      else for (let n = end + 1; n < pages; n += 1) push(n)
      push(pages)
      return shown
    }

    /* The strip itself, as a component rather than a block inside the panel.
       Two reasons it is its own thing: the panel keeps its state in a dozen
       hooks, so nothing could drive the pager without standing up the whole
       panel, and every pager bug worth catching is about which callback a
       button was handed — a previous that steps forward, a gap that jumps the
       wrong way. Given its state as props it can be rendered and pressed
       directly. The props keep the names the panel's locals already had. */
    function AuditPager(props) {
      const { t, auditPage, auditPages, auditBusy, auditHasPrev, auditHasNext } = props
      const { auditPrev, auditNext, auditGo, auditJumpGap } = props
      return h(
        'div',
        { className: 'dbmcp-audit-pager', role: 'navigation', 'aria-label': t('audit.paging') },
        h(
          'button',
          {
            type: 'button',
            className: 'dbmcp-btn is-small dbmcp-audit-prev',
            disabled: auditBusy || !auditHasPrev,
            onClick: auditPrev,
          },
          h('span', { className: 'dbmcp-audit-caret', 'aria-hidden': 'true' }, '‹'),
          t('audit.prevPage'),
        ),
        h(
          'div',
          { className: 'dbmcp-audit-pages' },
          auditPageItems(auditPage, auditPages).map((item, index) =>
            item.kind === 'gap'
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-audit-page-btn is-gap',
                    disabled: auditBusy,
                    /* The two ellipses do opposite things, so they cannot
                       share one spoken label. */
                    title: item.direction < 0 ? t('audit.gapHintBack') : t('audit.gapHint'),
                    'aria-label': item.direction < 0 ? t('audit.gapHintBack') : t('audit.gapHint'),
                    key: `gap-${index}`,
                    onClick: () => auditJumpGap(item.direction),
                  },
                  '…',
                )
              : item.page === auditPage
                ? h(
                    'span',
                    { className: 'dbmcp-audit-page-btn is-current', 'aria-current': 'page', key: `page-${item.page}` },
                    String(item.page),
                  )
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-audit-page-btn',
                      disabled: auditBusy,
                      key: `page-${item.page}`,
                      'aria-label': `${t('audit.jumpTo')} ${item.page}`,
                      onClick: () => auditGo(item.page),
                    },
                    String(item.page),
                  ),
          ),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'dbmcp-btn is-small dbmcp-audit-next',
            disabled: auditBusy || !auditHasNext,
            onClick: auditNext,
          },
          t('audit.nextPage'),
          h('span', { className: 'dbmcp-audit-caret', 'aria-hidden': 'true' }, '›'),
        ),
      )
    }

    function pythonLabel(t, python) {
      if (!python) return '-'
      if (python.ok) return `${python.command} ${python.version}`
      return `${t('state.failed')} · ${t('python.missing')}`
    }

    function emptyDraft() {
      return {
        id: '',
        name: '',
        group: '',
        kind: 'sqlite',
        readOnly: true,
        config: baseConfig('sqlite'),
        // DDL is a separate permission from writing rows: `create table` and
        // `drop table` change what everybody else reads, so they are opted into.
        allowDdl: false,
        password: '',
        /* Where the value in `password` came from: `auto` was filled in by a
           parsed connection string, `user` was typed. A string without a
           password may only clear an `auto` one — a typed password is the
           reader's and is left alone. */
        passwordSource: '',
        /* The connection an `auto` value was filled in for. Provenance alone
           says the box may be cleared; this says it must be, once the draft
           points somewhere else. */
        passwordTarget: '',
        /* Set when the settle rule below emptied the box, so the form can say
           why rather than let a blank field read as an oversight. */
        passwordDropped: false,
        hasSecret: false,
        secretBroken: false,
        nameTouched: false,
        idTouched: false,
      }
    }

    function draftFromSource(source) {
      const config = (source && source.config) || {}
      const draft = emptyDraft()
      const fallback = baseConfig(source.kind || 'sqlite')
      draft.id = source.id
      draft.name = source.name || ''
      draft.group = (source && source.group) || ''
      draft.kind = source.kind || 'sqlite'
      draft.readOnly = source.readOnly !== false
      draft.hasSecret = source.hasSecret === true
      draft.secretBroken = source.secretBroken === true
      draft.allowDdl = source.allowDdl === true
      draft.config = {
        ...fallback,
        file: config.file || '',
        host: config.host || fallback.host,
        port: config.port == null ? fallback.port : String(config.port),
        database: config.database || '',
        user: config.user || '',
        schema: config.schema || '',
        serviceName: config.serviceName || '',
        sid: config.sid || '',
        charset: config.charset || fallback.charset,
        sslMode: config.sslMode || '',
      }
      /* A cluster URL carries every node; dropping the list here made Edit show
         the first host as the whole endpoint and saving it collapsed the
         cluster into one node. */
      if (Array.isArray(config.hosts) && config.hosts.length > 1) {
        draft.config.hosts = config.hosts.map((node) => ({
          host: node && node.host,
          port: node && node.port != null ? Number(node.port) : null,
        }))
      }
      return draft
    }

    /** Render the current draft back to a connection string (never includes the password). */
    function canonicalUrl(draft) {
      const config = draft.config || {}
      if (draft.kind === 'sqlite') return config.file || ''
      const user = config.user ? `${config.user}@` : ''
      const port = config.port ? `:${config.port}` : ''
      const host = config.host || 'localhost'
      if (draft.kind === 'oracle') {
        // Service name and SID are different address forms: only the SID form
        // round-trips through `jdbc:oracle:thin:@host:port:sid`.
        if (config.serviceName) return `oracle://${user}${host}${port}/${config.serviceName}`
        if (config.sid && config.port) return `jdbc:oracle:thin:@${host}${port}:${config.sid}`
        return ''
      }
      // Dameng addresses the instance by host:port only; the database path is optional.
      if (draft.kind === 'dameng') {
        return `dameng://${user}${host}${port}${config.database ? `/${config.database}` : ''}`
      }
      // openGauss URLs carry the scheme the driver expects, and every node.
      if (draft.kind === 'gauss') {
        if (!config.database) return ''
        const nodes = Array.isArray(config.hosts) && config.hosts.length > 1
          ? config.hosts.map((node) => `${node.host}${node.port ? `:${node.port}` : ''}`).join(',')
          : `${host}${port}`
        return `opengauss://${user}${nodes}/${config.database}`
      }
      return config.database ? `${draft.kind}://${user}${host}${port}/${config.database}` : ''
    }

    /**
     * The part of a source a stored password belongs to.
     *
     * A password is only ever valid for the engine, the endpoint, the database
     * and the account it was typed for. Mirrors `credentialTarget` in
     * src/host.js; the server is the authority, this copy only lets the form
     * warn before the save.
     */
    function credentialTarget(draft) {
      const config = (draft && draft.config) || {}
      const kind = (draft && draft.kind) || ''
      if (kind === 'sqlite') return `sqlite|${String(config.file || '').toLowerCase()}`
      const port = config.port || ''
      const nodes = Array.isArray(config.hosts) && config.hosts.length > 0
        ? config.hosts.map((node) => `${String(node.host || '').toLowerCase()}:${node.port || port}`).sort().join(',')
        : `${String(config.host || '').toLowerCase()}:${port}`
      const database = String(config.database || config.serviceName || config.sid || '').toLowerCase()
      return `${kind}|${nodes}|${database}|${String(config.user || '').toLowerCase()}`
    }

    /**
     * Empty a password the form filled in itself once the draft points elsewhere.
     *
     * `passwordSource: 'auto'` says the box holds a value a connection string
     * carried, and `passwordTarget` says which connection that was. Knowing only
     * where the value came from was not enough: pasting
     * `postgresql://alice:s3cret@db1/app` and then typing bob, or another host or
     * database, into the structured fields moves the target without parsing
     * anything, so the next paste-time rule never ran and alice's secret was
     * saved under bob's name. The comparison is the same one the server makes
     * before it resets a stored secret, so the two ends agree.
     *
     * Every write to the draft goes through `commit`, so applying it there is
     * what makes the rule hold for all of them — the paste box, the structured
     * fields, the engine switch and the delete-the-string branch alike. A value
     * the reader typed is theirs and is never touched.
     */
    function settleSecret(draft) {
      if (!draft || draft.passwordSource !== 'auto') return draft
      if (!draft.password || draft.passwordTarget === credentialTarget(draft)) return draft
      return {
        ...draft,
        password: '',
        passwordSource: '',
        passwordTarget: '',
        passwordDropped: true,
      }
    }

    function SourceForm(props) {
      const t = props.t
      /* `persist` is set for a new source only: that form is the one a reader
         leaves half-typed (a connection string copied from somewhere else), so
         its fields outlive the panel. The edit form always starts from the
         source on the server. */
      const persisting = props.persist === true
      /* The page on its own asks for a word before a source is saved writable or
         with DDL on; inside DSH that stays a single click. */
      const standalone = props.standalone === true
      const [pendingDanger, setPendingDanger] = React.useState(null)
      /* The id whose overwrite the person already agreed to. The page is keyed by
         id on the server, so typing one that exists replaces that source — its
         type, host and password included. Asking once per id, rather than once
         per save, means changing the id to another existing one asks again. */
      const [overwriteFor, setOverwriteFor] = React.useState('')
      const [draft, setDraft] = React.useState(props.draft)
      const [raw, setRaw] = React.useState(() =>
        props.editing ? canonicalUrl(props.draft) : String(readPanel().createRaw || ''),
      )
      const [parsed, setParsed] = React.useState(null)
      const [saveSecret, setSaveSecret] = React.useState(true)
      const [busy, setBusy] = React.useState(false)
      const [probing, setProbing] = React.useState(false)
      const [probeResult, setProbeResult] = React.useState(null)
      const [error, setError] = React.useState(null)
      // Required fields stay unmarked until the first save attempt, so the form
      // does not open in a red state.
      const [missing, setMissing] = React.useState({})
      const editing = props.editing
      /* A saved password belongs to one connection. Once the form points
         somewhere else the stored one is not a password for that place any more,
         so the hint has to say so before the user saves and finds out. */
      const targetMoved = Boolean(editing) &&
        credentialTarget(draft) !== credentialTarget(draftFromSource(editing))
      /* The permissions belong to the old connection for the same reason the
         password does: "this account may write" was a decision about one
         endpoint, one database and one account. The server resets both on a
         target change whatever the form sends. Saying it here — and drawing the
         two switches as already withdrawn — means the person is not surprised by
         a source that came back read-only. */
      const permissionsWithdrawn = targetMoved && (
        editing.readOnly === false || editing.allowDdl === true
      )

      /** Every write to the draft goes through here, so the memory is never stale. */
      const commit = (next) => {
        /* Settled here rather than at each call site: a target that moves under
           an automatic password has to drop it wherever the move came from. */
        const settled = settleSecret(next)
        if (persisting) writePanel({ createDraft: draftForStorage(settled) })
        return settled
      }
      const patch = (changes) => setDraft((prev) => commit({ ...prev, ...changes }))
      const patchConfig = (changes) =>
        setDraft((prev) => commit({ ...prev, config: { ...prev.config, ...changes } }))

      const fillFrom = (result) => {
        setDraft((prev) => {
          const next = { ...prev, kind: result.kind, config: { ...prev.config, ...result.config } }
          /* A string that carries no password used to leave the previous one
             sitting in the box, so swapping `<user>:<secret>@host` for a bare
             `other@host` saved the old account's secret under the new name.
             Only a filled-in value is cleared; one the reader typed is theirs.
             The connection it was filled in for is remembered too, because a
             later edit to the structured fields moves the target just as a
             second paste does — `settleSecret` covers that half. */
          if (result.password) {
            next.password = result.password
            next.passwordSource = 'auto'
            next.passwordTarget = credentialTarget(next)
            next.passwordDropped = false
          } else if (prev.passwordSource === 'auto') {
            next.password = ''
            next.passwordSource = ''
            next.passwordTarget = ''
          }
          if (result.name && (!prev.nameTouched || !prev.name.trim())) next.name = result.name
          if (!editing && (!prev.idTouched || !prev.id.trim())) {
            next.id = uniqueId(result.name || result.kind, props.takenIds)
          }
          return commit(next)
        })
      }

      const onRawChange = (value) => {
        setRaw(value)
        if (persisting) writePanel({ createRaw: rawForStorage(value) })
        if (!value.trim()) {
          setParsed(null)
          // Deleting a recognised connection string also drops what it filled
          // in; editing keeps the identifier and group the source already owns.
          setDraft((prev) => {
            const fresh = emptyDraft()
            if (!editing) return commit(fresh)
            return commit({
              ...fresh,
              id: prev.id,
              nameTouched: prev.nameTouched,
              idTouched: prev.idTouched,
              group: prev.group,
              readOnly: prev.readOnly,
            })
          })
          setMissing({})
          setProbeResult(null)
          return
        }
        const result = parseConnectionText(value)
        setParsed({ ok: result.ok, code: result.code || null })
        if (result.ok) fillFrom(result)
      }

      const changeKind = (kind) => {
        setDraft((prev) =>
          commit({
            ...prev,
            kind,
            config: { ...baseConfig(kind), file: prev.config.file, user: prev.config.user, database: prev.kind === 'oracle' ? '' : prev.config.database },
          }),
        )
      }

      /* Leaving this read-only box cleared is how a source becomes writable, and
         turning DDL on is how its schema becomes changeable. Both are asked for
         by word rather than by click when the page runs on its own; inside DSH
         the click stays one click, because the agent's own gate is the global
         switch there. */
      const submit = (overwriteOk = false) => {
        setError(null)
        const needsCredentials = draft.kind !== 'sqlite'
        const needsTarget =
          draft.kind === 'oracle'
            ? !draft.config.serviceName.trim() && !draft.config.sid.trim()
            : draft.kind !== 'dameng' && !draft.config.database.trim()
        const incomplete = draft.kind === 'sqlite' ? !draft.config.file.trim() : !draft.config.host.trim() || needsTarget
        /* The paste box is a shortcut, not a second copy of the form. A draft
           whose structured fields already say where to connect has everything
           the save needs, so the connection string is only demanded when it is
           the only thing that could have supplied the address — otherwise a
           source filled in under "more settings" could be tested but never
           saved, and the complaint named the file field that was already full. */
        const gaps = {
          url: !raw.trim() && incomplete,
          user: needsCredentials && !String(draft.config.user || '').trim(),
          password: needsCredentials && !draft.password.trim() && (targetMoved || (!editing && !draft.hasSecret)),
        }
        setMissing(gaps)
        if (gaps.url || gaps.user || gaps.password) {
          /* SQLite takes a file path and no credentials, so the general "user and
             password are required" sentence told those users to fill fields the
             form does not even ask them for. */
          setError(needsCredentials ? t('form.requiredHint') : t('form.requiredPath'))
          return
        }
        if (incomplete) {
          setError(t('form.invalid'))
          return
        }
        const word = String(draft.id || '').trim() || 'writable'
        /* A source id that is already taken, on the "new source" page, is an
           overwrite: `/datasources/save` finds the existing entry and updates it,
           so the old type and connection are gone. Nothing in the form says so,
           which is why it is asked here — once per id, before the two permission
           questions, because replacing a source is the bigger surprise. */
        const typedId = String(draft.id || '').trim()
        const replaced = !editing && !overwriteOk && typedId && overwriteFor !== typedId &&
          (props.takenIds || []).includes(typedId)
        if (replaced) {
          powerDoor('form-overwrite')
          setPendingDanger({
            kind: 'form-overwrite',
            word: typedId,
            title: fmt(t('danger.overwriteTitle'), { name: typedId }),
            lines: [
              fmt(t('danger.overwriteBody'), { name: typedId }),
              t('danger.notABoundary'),
            ],
            run: () => {
              setPendingDanger(null)
              setOverwriteFor(typedId)
              submit(true)
            },
          })
          return
        }
        const wasReadOnly = editing ? editing.readOnly !== false : true
        const willWiden = standalone && draft.readOnly !== true && wasReadOnly
        if (willWiden) {
          powerDoor('form-read-only')
          setPendingDanger({
            kind: 'form-read-only',
            word,
            title: fmt(t('danger.writableTitle'), { name: draft.name || draft.id || draft.kind }),
            lines: [
              fmt(t('danger.writableBody'), { name: draft.name || draft.id || draft.kind }),
              t('danger.notABoundary'),
            ],
            run: () => {
              setPendingDanger(null)
              askDdlIfWidening(overwriteOk)
            },
          })
          return
        }
        askDdlIfWidening(overwriteOk)
      }

      /* Second question, after the writable one: schema changes are a further
         step, so they are asked about on their own rather than folded into the
         first sentence. */
      const askDdlIfWidening = (overwriteOk = false) => {
        const wasDdl = editing ? editing.allowDdl === true : false
        if (!standalone || draft.allowDdl !== true || wasDdl) {
          void doSubmit(overwriteOk)
          return
        }
        const word = String(draft.id || '').trim() || 'allow-ddl'
        powerDoor('form-ddl')
        setPendingDanger({
          kind: 'form-ddl',
          word,
          title: fmt(t('danger.ddlTitle'), { name: draft.name || draft.id || draft.kind }),
          lines: [
            fmt(t('danger.ddlBody'), { name: draft.name || draft.id || draft.kind }),
            t('danger.notABoundary'),
          ],
          run: () => {
            setPendingDanger(null)
            void doSubmit(overwriteOk)
          },
        })
      }

      const doSubmit = async (overwriteOk = false) => {
        setBusy(true)
        try {
          const body = {
            id: draft.id.trim(),
            name: draft.name.trim() || draft.id || t('form.untitled'),
            group: (draft.group || '').trim(),
            kind: draft.kind,
            /* The server withdraws both on a target change whatever this says;
               sending the withdrawn values keeps the two ends telling the same
               story instead of posting a permission the save is about to drop. */
            readOnly: permissionsWithdrawn ? true : draft.readOnly,
            config: { ...draft.config, port: draft.config.port ? Number(draft.config.port) : undefined },
            allowDdl: permissionsWithdrawn ? false : draft.allowDdl === true,
            password: saveSecret && draft.password !== '' ? draft.password : undefined,
            /* Replacing a row is only allowed when the caller says so: the save
               refuses a target change otherwise, because an id typed on the "new
               source" page must not quietly take over an existing source. An edit
               is deliberate, and the overwrite door already asked on the new
               page, so both send the flag; a plain create does not. The door's
               answer travels here as an argument — the state it also stores is
               only set on the next render, so reading it back would still see
               the old value and refuse the very save the person just approved. */
            overwrite: Boolean(editing) || overwriteOk === true || overwriteFor === draft.id.trim(),
          }
          if (!body.id) delete body.id
          const data = await apiPost('/datasources/save', body)
          /* The scratch draft has become a real source: drop it so the next
             "new source" opens empty instead of pre-filled with this one. */
          if (persisting) forgetCreateDraft()
          /* The server clears the stored password when the edit moved the source
             to another connection; that is worth saying rather than leaving the
             user with a Test that fails for a reason they cannot see. The same
             answer says whether the write permission was withdrawn. */
          props.onSaved(data.datasource, data.secret || null, data.permissions || null)
        } catch (caught) {
          /* Two refusals share `existingId`, and they mean opposite things: the
             duplicate sentence says "this address and user are already in use,
             just use that row", while an overwrite conflict says the id belongs
             to a source pointing somewhere else. Telling them apart by `code`
             keeps the first from being shown for the second. */
          const payload = (caught && caught.payload) || {}
          const existingId = payload.existingId
          if (existingId && payload.code === 'would_overwrite') {
            setError(fmt(t('form.overwriteRefused'), { name: existingId }))
          } else if (existingId) {
            setError(fmt(t('form.duplicate'), { name: existingId }))
          } else {
            setError(failureText(t, payload.error || payload, String((caught && caught.message) || caught)))
          }
        } finally {
          setBusy(false)
        }
      }

      /** Probes the draft as typed, before it is saved. */
      const testDraft = async () => {
        setError(null)
        setProbeResult(null)
        const needsTarget =
          draft.kind === 'oracle'
            ? !String(draft.config.serviceName || '').trim() && !String(draft.config.sid || '').trim()
            : draft.kind !== 'dameng' && !String(draft.config.database || '').trim()
        const incomplete = draft.kind === 'sqlite' ? !String(draft.config.file || '').trim() : !String(draft.config.host || '').trim() || needsTarget
        if (incomplete) {
          setError(t('form.invalid'))
          return
        }
        setProbing(true)
        try {
          const body = {
            kind: draft.kind,
            config: { ...draft.config, port: draft.config.port ? Number(draft.config.port) : undefined },
          }
          if (draft.id && props.editing) body.id = draft.id.trim()
          if (draft.password !== '') body.password = draft.password
          const data = await apiPost('/datasources/test', body)
          setProbeResult({
            ok: Boolean(data.probe && data.probe.ok),
            code: (data.probe && data.probe.code) || '',
            message: (data.probe && data.probe.message) || t('form.probeUnknown'),
            ms: data.probe && data.probe.latencyMs,
          })
        } catch (caught) {
          const payload = (caught && caught.payload) || null
          setProbeResult({
            ok: false,
            code: (payload && payload.code) || '',
            message: String((caught && caught.message) || caught),
          })
        } finally {
          setProbing(false)
        }
      }

      const manual = []
      if (draft.kind === 'sqlite') {
        manual.push(
          h(
            Field,
            { key: 'file', wide: true, label: t('form.file'), hint: t('form.fileHint') },
            h(TextInput, { value: draft.config.file, onChange: (value) => patchConfig({ file: value }) }),
          ),
        )
      } else {
        manual.push(
          h(
            Field,
            { key: 'host', label: t('form.host') },
            h(TextInput, { value: draft.config.host, onChange: (value) => patchConfig({ host: value }) }),
          ),
          h(
            Field,
            { key: 'port', label: t('form.port') },
            h(TextInput, {
              value: draft.config.port,
              placeholder: DEFAULT_PORTS[draft.kind] || '',
              onChange: (value) => patchConfig({ port: value.replace(/[^\d]/g, '') }),
            }),
          ),
        )
        if (draft.kind === 'oracle') {
          manual.push(
            h(
              Field,
              { key: 'serviceName', label: t('form.serviceName') },
              h(TextInput, { value: draft.config.serviceName, onChange: (value) => patchConfig({ serviceName: value }) }),
            ),
            h(
              Field,
              { key: 'sid', label: t('form.sid'), hint: t('form.sidHint') },
              h(TextInput, { value: draft.config.sid, onChange: (value) => patchConfig({ sid: value }) }),
            ),
          )
        } else {
          manual.push(
            h(
              Field,
              { key: 'database', label: t('form.database') },
              h(TextInput, { value: draft.config.database, onChange: (value) => patchConfig({ database: value }) }),
            ),
          )
        }
        manual.push(
          h(
            Field,
            { key: 'schema', label: t('form.schema'), hint: t('form.schemaHint') },
            h(TextInput, { value: draft.config.schema, onChange: (value) => patchConfig({ schema: value }) }),
          ),
        )
      }
      if (draft.kind === 'postgres' || draft.kind === 'gauss') {
        manual.push(
          h(
            Field,
            { key: 'sslMode', label: t('form.sslMode') },
            h(
              'select',
              {
                className: 'dbmcp-select',
                value: draft.config.sslMode || '',
                onChange: (event) => patchConfig({ sslMode: event.target.value }),
              },
              h('option', { value: '' }, 'default'),
              h('option', { value: 'disable' }, 'disable'),
              h('option', { value: 'prefer' }, 'prefer'),
              h('option', { value: 'require' }, 'require'),
            ),
          ),
        )
      }
      if (draft.kind === 'mysql') {
        manual.push(
          h(
            Field,
            { key: 'charset', label: t('form.charset') },
            h(TextInput, { value: draft.config.charset, onChange: (value) => patchConfig({ charset: value }) }),
          ),
        )
      }

      const note = (text, extra) =>
        h(
          'p',
          { className: 'dbmcp-form-note' },
          h('span', { className: 'dbmcp-form-mark', 'aria-hidden': 'true' }, 'i'),
          h('span', null, text),
          extra || null,
        )

      return h(
        'div',
        { className: 'dbmcp-form is-page' },
        error
          ? h(
              'div',
              { className: 'dbmcp-notice is-error' },
              h('span', null, error),
              h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setError(null) }, '×'),
            )
          : null,
        h(
          'section',
          { className: 'dbmcp-form-section' },
          h(
            'div',
            { className: 'dbmcp-form-head' },
            h('span', { className: 'dbmcp-form-label' }, t('form.paste')),
            h('span', { className: 'dbmcp-tag' }, t('form.smart')),
          ),
          h(TextInput, {
            value: raw,
            onChange: (value) => {
              onRawChange(value)
              if (missing.url) setMissing((prev) => ({ ...prev, url: false }))
            },
            invalid: missing.url === true,
            placeholder: t('form.pastePlaceholder'),
            autoFocus: !editing,
          }),
          note(
            editing ? t('form.pasteHintEdit') : t('form.pasteHintShort'),
            parsed
              ? h(
                  'span',
                  { className: 'dbmcp-parse ' + (parsed.ok ? 'is-ok' : 'is-bad') },
                  /* "not recognized" alone leaves the reader guessing whether the
                     shape is wrong or the engine is simply unsupported here. */
                  parsed.ok
                    ? t('form.parseOk')
                    : parsed.code === 'scheme'
                      ? t('form.parseBadScheme')
                      : parsed.code === 'jdbc'
                        ? t('form.parseBadJdbc')
                        : t('form.parseBad'),
                )
              : null,
          ),
        ),
        h(
          'section',
          { className: 'dbmcp-form-section is-two' },
          h(
            'div',
            { className: 'dbmcp-form-cell' },
            h('label', { className: 'dbmcp-form-label' }, t('form.user')),
            h(TextInput, {
              value: draft.config.user,
              placeholder: t('form.userPlaceholder'),
              onChange: (value) => {
                patchConfig({ user: value })
                if (missing.user) setMissing((prev) => ({ ...prev, user: false }))
              },
              invalid: missing.user === true,
              autoComplete: 'off',
            }),
          ),
          h(
            'div',
            { className: 'dbmcp-form-cell' },
            h(
              'div',
              { className: 'dbmcp-form-head' },
              h('label', { className: 'dbmcp-form-label' }, t('form.password')),
              h(
                'label',
                { className: 'dbmcp-check' },
                h('input', {
                  type: 'checkbox',
                  checked: saveSecret,
                  onChange: (event) => setSaveSecret(event.target.checked),
                }),
                h('span', null, t('form.savePassword')),
              ),
            ),
            h(TextInput, {
              type: 'password',
              value: draft.password,
              autoComplete: 'new-password',
              invalid: missing.password === true,
              placeholder: draft.hasSecret ? '********' : t('form.passwordEmpty'),
              onChange: (value) => {
                // Typing makes the value the reader's own: a later connection
                // string without a password no longer clears it, and neither
                // does a change of target.
                patch({
                  password: value,
                  passwordSource: value === '' ? '' : 'user',
                  passwordTarget: '',
                  passwordDropped: false,
                })
                if (missing.password && value.trim()) setMissing((prev) => ({ ...prev, password: false }))
              },
            }),
            draft.hasSecret && !targetMoved ? h('span', { className: 'dbmcp-hint' }, t('form.passwordKeep')) : null,
            targetMoved ? h('span', { className: 'dbmcp-hint is-warn' }, t('form.passwordMoved')) : null,
            /* The box emptied itself because the target moved under a value a
               string had filled in. Without this line a blank password box reads
               as one the reader forgot to fill, not as one the form just cleared
               on purpose. */
            draft.passwordDropped ? h('span', { className: 'dbmcp-hint is-warn' }, t('form.passwordDropped')) : null,
            draft.secretBroken ? h('span', { className: 'dbmcp-hint is-warn' }, t('form.schemaBroken')) : null,
          ),
        ),
        h(
          'details',
          { className: 'dbmcp-advanced is-page' },
          h(
            'summary',
            null,
            h('span', { className: 'dbmcp-advanced-title' }, t('form.more')),
            h('span', { className: 'dbmcp-advanced-hint' }, t('form.moreHint')),
          ),
          h(
            'div',
            { className: 'dbmcp-form-inner' },
            h(
              'div',
              { className: 'dbmcp-form-section is-three' },
              h(
                Field,
                { key: 'name', label: t('form.name'), hint: t('form.optional') },
                h(TextInput, {
                  value: draft.name,
                  placeholder: draft.id || '',
                  onChange: (value) => patch({ name: value, nameTouched: true }),
                }),
              ),
              h(
                Field,
                { key: 'group', label: t('form.group'), hint: t('form.groupHint') },
                h(TextInput, {
                  value: draft.group || '',
                  placeholder: t('group.unassigned'),
                  onChange: (value) => patch({ group: value }),
                }),
              ),
              h(
                Field,
                { key: 'id', label: t('form.id'), hint: editing ? null : t('form.idHint') },
                h(TextInput, {
                  value: draft.id,
                  disabled: Boolean(editing),
                  placeholder: 'prod-main',
                  onChange: (value) =>
                    patch({ id: value.toLowerCase().replace(/[^a-z0-9-]/g, ''), idTouched: true }),
                }),
              ),
            ),
            h(
              'div',
              { className: 'dbmcp-form-section is-two' },
              h(
                Field,
                { key: 'kind', label: t('form.kind') },
                h(
                  'select',
                  {
                    className: 'dbmcp-select',
                    value: draft.kind,
                    disabled: Boolean(editing),
                    onChange: (event) => changeKind(event.target.value),
                  },
                  KINDS.map((kind) => h('option', { key: kind, value: kind }, kind)),
                ),
              ),
            ),
            h('div', { className: 'dbmcp-form-section is-two' }, manual),
            // DDL is its own switch, the same shape as the writable switch on
            // a row: a source can take `insert` and still be one whose tables
            // belong to somebody else, so shape-changing statements opt in.
            // It only means anything while the source is writable, so it is
            // hidden until the read-only box below is unticked — the same rule
            // the row applies, so the two never disagree about the same source.
            draft.readOnly === false
              ? h(
                  'div',
                  { className: 'dbmcp-policy' },
                  h(Switch, {
                    checked: draft.allowDdl === true && !permissionsWithdrawn,
                    label: t('form.allowDdl'),
                    title: t('form.allowDdlHint'),
                    disabled: permissionsWithdrawn,
                    onChange: (next) => patch({ allowDdl: next }),
                  }),
                  /* Once the target moves, both permissions are drawn as taken
                     away rather than left showing the old, now meaningless, yes. */
                  permissionsWithdrawn
                    ? h('span', { className: 'dbmcp-hint is-warn' }, t('form.permissionsWithdrawn'))
                    : null,
                )
              : null,
            h(
              'div',
              { className: 'dbmcp-readonly' },
              h(
                'label',
                { className: 'dbmcp-check' },
                h('input', {
                  type: 'checkbox',
                  checked: permissionsWithdrawn ? true : draft.readOnly,
                  disabled: permissionsWithdrawn,
                  onChange: (event) => patch({ readOnly: event.target.checked }),
                }),
                h('span', null, t('form.readOnly')),
                h('span', { className: 'dbmcp-help', title: t('form.readOnlyHint'), 'aria-hidden': 'true' }, '?'),
              ),
              h('span', { className: 'dbmcp-hint' }, t('form.readOnlyHint')),
            ),
          ),
        ),
        probeResult
          ? h(
              'div',
              { className: 'dbmcp-notice' + (probeResult.ok ? '' : ' is-error') },
              h(
                'span',
                null,
                probeResult.ok
                  ? fmt(t('form.probeOk'), { name: draft.name || draft.id || draft.kind, ms: probeResult.ms == null ? '—' : probeResult.ms })
                  : `${t('form.probeFail')} ${failureText(t, probeResult, t('form.probeUnknown'))}`,
              ),
              h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setProbeResult(null) }, '×'),
            )
          : null,
        pendingDanger
          ? h(DangerConfirm, {
              t,
              word: pendingDanger.word,
              title: pendingDanger.title,
              lines: pendingDanger.lines,
              onCancel: () => setPendingDanger(null),
              onConfirm: () => {
                const request = pendingDanger
                setPendingDanger(null)
                request.run()
              },
            })
          : null,
        h(
          'div',
          { className: 'dbmcp-form-foot' },
          h(
            'button',
            { type: 'button', className: 'dbmcp-btn', disabled: busy || probing, onClick: testDraft },
            probing ? t('action.testing') : t('action.test'),
          ),
          h(
            'button',
            { type: 'button', className: 'dbmcp-btn is-primary is-save', disabled: busy || probing, onClick: () => submit() },
            busy ? t('action.saving') : t('action.save'),
          ),
          h('span', { className: 'dbmcp-form-foot-hint' }, t('form.autoApply')),
        ),
      )
    }

    /** Tables grouped by schema; the group order is stable and alphabetical. */
    /** Brand colours keep the four engines readable without an icon font. */
const KIND_BADGE = {
  postgres: { label: 'PG', color: '#336791' },
  gauss: { label: 'GS', color: '#00a3a3' },
  mysql: { label: 'MY', color: '#00758f' },
  oracle: { label: 'OR', color: '#c74634' },
  dameng: { label: 'DM', color: '#b31b2c' },
  sqlite: { label: 'SQ', color: '#003b5c' },
}

const kindBadge = (kind) => {
  const key = String(kind || '').trim().toLowerCase()
  if (KIND_BADGE[key]) return KIND_BADGE[key]
  const label = key ? key.slice(0, 2).toUpperCase() : '?'
  return { label, color: 'var(--dsw-alias-label-secondary)' }
}

/**
 * The identifier is the value every MCP tool takes as its `datasource`
 * argument, which is why it is a labelled chip and not a tail on the target
 * line: click it to copy the exact token the user has to type in chat.
 */
function IdChip(props) {
  const { t, id, copied, onCopy } = props
  if (!id) return null
  return h(
    'button',
    {
      type: 'button',
      className: 'dbmcp-idchip' + (copied ? ' is-copied' : ''),
      title: copied ? t('sources.idCopied') : `${id} — ${t('sources.idChipHint')}`,
      'aria-label': `${t('sources.idChip')}: ${id}`,
      onClick: (event) => {
        event.stopPropagation()
        if (typeof onCopy === 'function') onCopy(id)
      },
    },
    h('span', { className: 'dbmcp-idchip-key' }, t('sources.idChip')),
    h('code', { className: 'dbmcp-idchip-value' }, id),
    copied ? h('span', { className: 'dbmcp-idchip-mark', 'aria-hidden': 'true' }, '✓') : null,
  )
}

/**
 * One data source drawn as a card. Both the Data sources page and the SQL
 * picker use this shape: a checkbox, the engine badge, the name, the target
 * and the identifier chip. The surrounding page owns every interaction and
 * passes in the optional drag handle, name editor, status area and actions,
 * so the picker can reuse the full card while leaving out what it does not
 * need.
 */
function SourceRow(props) {
  const {
    t,
    source,
    checked = false,
    disabled = false,
    onToggle,
    stateClass = '',
    rowProps = {},
    grip = null,
    titleNode = null,
    afterMeta = null,
    actions = null,
    footer = null,
    copied = false,
    onCopy,
  } = props
  const badge = kindBadge(source.kind)
  const title = source.name || source.id
  return h(
    'li',
    {
      ...rowProps,
      className: 'dbmcp-item' + (checked ? ' is-selected' : '') + stateClass,
    },
    h(
      'div',
      { className: 'dbmcp-item-row' },
      grip,
      h(
        'label',
        { className: 'dbmcp-item-pick', title: source.name || source.id },
        h('input', {
          type: 'checkbox',
          checked,
          disabled,
          'aria-label': title,
          onChange: () => {
            if (typeof onToggle === 'function') onToggle(source.id)
          },
        }),
      ),
      h(
        'span',
        {
          className: 'dbmcp-kind-badge',
          style: {
            color: badge.color,
            background: `color-mix(in srgb, ${badge.color} 12%, transparent)`,
            borderColor: `color-mix(in srgb, ${badge.color} 26%, transparent)`,
          },
          title: source.kind,
        },
        badge.label,
      ),
      h(
        'div',
        { className: 'dbmcp-item-main' },
        titleNode ||
          h('div', { className: 'dbmcp-item-name' }, h('span', null, title)),
        h(
          'div',
          { className: 'dbmcp-item-meta' },
          source.target ? h('span', { className: 'dbmcp-item-target' }, source.target) : null,
          h(IdChip, { t, id: source.id, copied, onCopy }),
        ),
        afterMeta,
      ),
      actions,
    ),
    footer,
  )
}

/** Clipboard write that still works when the async API is blocked by the host shell. */
async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch (error) {
      /* fall through to the textarea trick */
    }
  }
  const holder = document.createElement('textarea')
  holder.value = text
  holder.setAttribute('readonly', 'readonly')
  holder.style.position = 'fixed'
  holder.style.top = '-1000px'
  holder.style.opacity = '0'
  document.body.appendChild(holder)
  holder.select()
  const done = document.execCommand('copy')
  document.body.removeChild(holder)
  if (!done) throw new Error('the clipboard is not available')
}

/** A stored probe that ended in failure is what the red row is about. */
const probeFailed = (source) => Boolean(source && source.lastProbe && source.lastProbe.ok === false)

/** Older registries still carry `host:port / database`; a pasted report wants no padding. */
const reportTarget = (source) => {
  const raw = String((source && source.target) || '').trim()
  if (!raw) return '-'
  return raw.replace(/\s+\/\s+/g, '/')
}

/** Whole failure report for one source, so it can be pasted straight into an issue. */
const probeReport = (source, plugin) => {
  const probeInfo = (source && source.lastProbe) || {}
  return [
    `datasource: ${source.name || source.id}`,
    `id: ${source.id}`,
    `kind: ${source.kind}`,
    `target: ${reportTarget(source)}`,
    probeInfo.at ? `at: ${localStamp(probeInfo.at)}` : '',
    `error: ${probeInfo.message || '-'}`,
    plugin ? `plugin: ${plugin.name} ${plugin.version}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

const sourceMatches = (source, needle) => {
  const text = String(needle || '').trim().toLowerCase()
  if (!text) return true
  const hay = [source.name, source.id, source.kind, source.target, source.group, source.lastProbe && source.lastProbe.message]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  return hay.includes(text)
}

/**
 * The same search, over exactly the fields a picker row draws.
 *
 * `sourceMatches` also reads the connection target and the last probe message,
 * because the Data sources page prints both. A row that shows only the id, the
 * name, the kind and the group cannot: `re` would match `gauss-sample`, since
 * its target ends in `postgres`, and a hit on something the row does not show
 * reads as a wrong match rather than a clever one.
 */
const pickMatches = (source, needle) => {
  const text = String(needle || '').trim().toLowerCase()
  if (!text) return true
  const hay = [source.name, source.id, source.kind, source.group, source.target].filter(Boolean).join(' ').toLowerCase()
  return hay.includes(text)
}

/**
 * Section order for the list. "Ungrouped" is a bucket like any other, but it is
 * not a declared group, so it has to be added here — otherwise filtering on it
 * renders nothing.
 */
function sectionOrder(groupNames, sources, narrowing) {
  const names = groupNames.slice()
  const loose = sources.some((source) => !String(source.group || '').trim())
  if (loose) names.push('')
  if (!narrowing) return names.indexOf('') === -1 ? [...names, ''] : names
  return names.filter((name) => sources.some((source) => String(source.group || '').trim() === name))
}

/**
 * The groups a registry knows, in the order the list draws them. Declared
 * groups count even while empty; a group only a source names counts as well.
 */
function sourceGroupNames(sources, declared) {
  const seen = new Set()
  for (const name of Array.isArray(declared) ? declared : []) {
    const key = String(name || '').trim()
    if (key) seen.add(key)
  }
  for (const source of Array.isArray(sources) ? sources : []) {
    const key = String(source && source.group || '').trim()
    if (key) seen.add(key)
  }
  return [...seen].sort((a, b) => a.localeCompare(b))
}

/**
 * One grouping rule for every source list. The Data sources page and the SQL
 * picker both read their sections from here, so a group is ordered, nested and
 * named the same way on both pages. `narrowing` drops groups the visible rows
 * do not reach, as a search does.
 */
function sourceGroupSections(sources, groupNames, narrowing) {
  const rows = Array.isArray(sources) ? sources : []
  const names = Array.isArray(groupNames) ? groupNames : []
  const buckets = new Map()
  for (const name of names) buckets.set(name, [])
  for (const source of rows) {
    const key = String(source && source.group || '').trim()
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(source)
  }
  return sectionOrder(names, rows, narrowing === true).map((name) => ({
    name,
    items: buckets.get(name) || [],
  }))
}

/**
 * One grouped source list for all three pages: the Data sources page, the SQL
 * picker and the export picker. The caller still owns the rows and selection.
 * Rename state comes down in `groupTools` so every list edits through the
 * registry callbacks the page already uses.
 */
function SourceGroupList(props) {
  const t = props.t
  const sections = Array.isArray(props.sections) ? props.sections : []
  const collapsed = Array.isArray(props.collapsed) ? props.collapsed : []
  const checkedIds = Array.isArray(props.checkedIds) ? props.checkedIds : []
  const dragIds = Array.isArray(props.dragIds) ? props.dragIds : []
  const groupTools = props.groupTools || null
  const editingGroup = groupTools ? groupTools.editingGroup : null
  const pendingGroupDelete = groupTools ? groupTools.pendingGroupDelete : null
  const canRename = Boolean(groupTools && typeof groupTools.renameGroup === 'function')
  const canDrop = typeof props.onDropItems === 'function'
  const [dragOverGroup, setDragOverGroup] = React.useState(null)
  const renderItem = props.renderItem
  const listClass = props.listClassName || 'dbmcp-list'
  const listOf = (items) =>
    h(
      'ul',
      { className: listClass + (dragIds.length > 1 ? ' is-dragging-block' : '') },
      items.map((item) => renderItem(item)),
    )
  const onlyLoose = sections.length === 1 && sections[0].name === '' && sections[0].items.length > 0
  if (onlyLoose) return listOf(sections[0].items)
  return h(
    'div',
    { className: 'dbmcp-groups' },
    sections.map((section) => {
      const name = section.name
      const items = section.items
      const allChecked = items.length > 0 && items.every((item) => checkedIds.includes(item.id))
      const renaming = editingGroup !== null && editingGroup.from === name
      const folded = collapsed.includes(name)
      const dropTarget = name
      return h(
        'section',
        {
          className: 'dbmcp-group' + (dragOverGroup === dropTarget ? ' is-over' : ''),
          key: name || '__none',
          onDragOver: canDrop
            ? (event) => {
                event.preventDefault()
                if (dragOverGroup !== dropTarget) setDragOverGroup(dropTarget)
              }
            : undefined,
          onDragLeave: canDrop
            ? () => setDragOverGroup((prev) => (prev === dropTarget ? null : prev))
            : undefined,
          onDrop: canDrop
            ? (event) => {
                event.preventDefault()
                setDragOverGroup(null)
                let ids = dragIds
                try {
                  const packed = event.dataTransfer.getData('application/x-dbmcp-rows')
                  if (packed) ids = JSON.parse(packed)
                } catch (error) {
                  /* fall back to the block remembered on dragstart */
                }
                if (typeof props.onDragEnd === 'function') props.onDragEnd()
                if (Array.isArray(ids) && ids.length > 0) void props.onDropItems(ids, name)
              }
            : undefined,
        },
        h(
          'header',
          { className: props.headerClassName || 'dbmcp-group-head' },
          h('input', {
            type: 'checkbox',
            className: 'dbmcp-group-pick',
            checked: allChecked,
            disabled: props.groupDisabled === true,
            onChange: () => props.onToggleGroupItems(items),
            title: t('group.selectAll'),
            'aria-label': t('group.selectAll'),
          }),
          h('button', {
            type: 'button',
            className: 'dbmcp-fold' + (folded ? '' : ' is-open'),
            'aria-expanded': !folded,
            'aria-label': name || t('group.unassigned'),
            title: folded ? t('group.expand') : t('group.collapse'),
            onClick: () => props.onToggleGroup(name),
          }),
          renaming
            ? h(
                'form',
                {
                  className: 'dbmcp-group-edit',
                  onSubmit: (event) => {
                    event.preventDefault()
                    void groupTools.renameGroup()
                  },
                },
                h(TextInput, {
                  value: editingGroup.name,
                  onChange: (value) => groupTools.setEditingGroup({ from: name, name: value }),
                  autoFocus: true,
                  onKeyDown: (event) => {
                    if (event.key === 'Escape') groupTools.setEditingGroup(null)
                  },
                }),
                h('button', { type: 'submit', className: 'dbmcp-btn is-small is-primary' }, t('group.save')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small',
                    onClick: () => groupTools.setEditingGroup(null),
                  },
                  t('group.cancel'),
                ),
              )
            : h(
                'span',
                {
                  className: 'dbmcp-group-name' + (name && canRename ? ' is-renamable' : ''),
                  title: name && canRename ? t('group.renameHint') : undefined,
                  onDoubleClick: () => {
                    if (name && canRename) groupTools.setEditingGroup({ from: name, name })
                  },
                },
                name || t('group.unassigned'),
              ),
          h('span', { className: 'dbmcp-hint' }, t('group.count').replace('{n}', String(items.length))),
          props.allowDelete === true && canRename && name !== '' && !renaming
            ? h(
                'span',
                { className: 'dbmcp-group-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small is-plain is-danger',
                    onClick: () => void groupTools.removeGroup(name),
                    onBlur: () => groupTools.setPendingGroupDelete((prev) => (prev === name ? null : prev)),
                  },
                  pendingGroupDelete === name ? t('group.deleteConfirm') : t('group.delete'),
                ),
              )
            : null,
        ),
        folded || items.length === 0
          ? folded
            ? null
            : h('div', { className: 'dbmcp-hint dbmcp-group-empty' }, t('group.empty'))
          : listOf(items),
      )
    }),
  )
}

/**
 * The order a drop should produce.
 *
 * A group of checked rows drags as one block: the block keeps its own relative
 * order and lands whole — above `target`, or below it when `after`. No row in
 * the block is left behind at the old position.
 */
function reorderForDrop(order, moving, target, after) {
  const block = order.filter((id) => moving.includes(id) && id !== target)
  if (block.length === 0) return order.slice()
  const rest = order.filter((id) => !block.includes(id))
  const at = rest.indexOf(target)
  if (at < 0) return rest.concat(block)
  const cut = at + (after ? 1 : 0)
  return rest.slice(0, cut).concat(block, rest.slice(cut))
}

function groupTables(tables) {
  const buckets = new Map()
  for (const table of tables || []) {
    const key = table.schema || ''
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(table)
  }
  return Array.from(buckets.entries()).sort((left, right) => (left[0] || '').localeCompare(right[0] || ''))
}

    function tableMatches(table, needle) {
      if (!needle) return true
      return (
        String(table.name || '').toLowerCase().includes(needle) ||
        String(table.schema || '').toLowerCase().includes(needle)
      )
    }

    /**
     * The columns of one table narrowed by what the reader typed over the grid.
     *
     * Matching is name first and type too — someone hunting every `timestamp`
     * column should not have to know its name — and is case-insensitive on
     * both. A blank needle is no needle: the whole list comes back untouched,
     * which is what the grid draws before anyone types and after they clear.
     */
    function filterColumns(columns, needle) {
      const list = Array.isArray(columns) ? columns : []
      const query = String(needle === null || needle === undefined ? '' : needle).trim().toLowerCase()
      if (!query) return list
      return list.filter((column) => {
        const name = String((column && column.name) || '').toLowerCase()
        const type = String((column && column.type) || '').toLowerCase()
        return name.includes(query) || type.includes(query)
      })
    }

    /**
     * The schema tree to draw: the groups the reply carried, plus a header for
     * every schema the catalog named that no listed table belongs to.
     *
     * Those extra headers are the whole point. A catalogue with more tables
     * than one reply can carry is cut, and a schema whose tables all fall past
     * the cut used to leave no trace — the tree agreed with the cut and the
     * schema looked like it did not exist.
     */
    function mergeSchemaGroups(groups, schemas) {
      const known = new Set(groups.map(([schema]) => schema))
      const extra = (schemas || [])
        .map((name) => String(name))
        .filter((name) => !known.has(name))
        .sort((left, right) => left.localeCompare(right))
        .map((name) => [name, []])
      return groups.concat(extra).sort((left, right) => (left[0] || '').localeCompare(right[0] || ''))
    }

    /**
     * Apply the filter. A group with tables is kept when one of them matches; an
     * empty group has no table to match, so it is kept when its own NAME matches
     * — which is how a schema whose tables were cut off stays findable.
     */
    function filterSchemaGroups(groups, needle) {
      return groups
        .map(([schema, items]) => {
          const matched = (items || []).filter((table) => tableMatches(table, needle))
          const keepEmpty = (items || []).length === 0 && (!needle || String(schema || '').toLowerCase().includes(needle))
          return [schema, matched, keepEmpty]
        })
        .filter(([, matched, keepEmpty]) => matched.length > 0 || keepEmpty)
    }

    function connectionMatches(item, needle) {
      if (!needle) return true
      return [item.name, item.id, item.target, item.user, item.kind].some((value) =>
        String(value || '').toLowerCase().includes(needle),
      )
    }

    function foldName(value) {
      return String(value || '').trim().toLowerCase()
    }

    /* A source may hold the same table name in two schemas at once, so a name
       the panel prints has to carry its schema or `customer.id` reads as one
       table appearing twice. The schema is optional on every field that can
       hold one: a single-schema source keeps the short name it always had,
       and nothing grows a `public.` prefix. */
    function spellName(schema, table) {
      const name = String(table || '').trim()
      const owner = String(schema || '').trim()
      return owner && name ? `${owner}.${name}` : name
    }

    /** A `{table, column, schema?}` endpoint as `schema.table.column`. */
    function spellColumn(endpoint) {
      if (!endpoint || !endpoint.table) return ''
      const name = spellName(endpoint.schema, endpoint.table)
      return endpoint.column ? `${name}.${endpoint.column}` : name
    }

    /** A `{table, column, schema?}` pair as `from → to`, both sides spelled. */
    function spellEdge(edge) {
      if (!edge || !edge.from || !edge.to) return ''
      return `${spellColumn(edge.from)} → ${spellColumn(edge.to)}`
    }

    /* Which family a column type belongs to. Two columns can only be joined when
       their families match: `order_no` as varchar and as integer are different
       questions about the same order, and a join between them would compare text
       to a number. Unknown types fall back to `any`, because refusing to suggest a
       join is worse than suggesting one the reader can decline. */
    function columnFamily(type) {
      const text = String(type || '')
        .trim()
        .toLowerCase()
      if (!text) return 'any'
      if (/(char|text|clob|string|uuid|enum|jsonb?|xml)/.test(text)) return 'text'
      if (/(int|serial|decimal|numeric|real|double|float|money)/.test(text)) return 'number'
      if (/(timestamp|datetime|date|time|interval)/.test(text)) return 'date'
      if (/bool/.test(text)) return 'bool'
      if (/(bytea|blob|binary|bit)/.test(text)) return 'binary'
      return 'any'
    }

    function typesJoin(left, right) {
      const a = columnFamily(left)
      const b = columnFamily(right)
      return a === 'any' || b === 'any' || a === b
    }

    /* A bare `id`, `code`, `created_at` and friends say nothing: nearly every
       table has one, so matching them would suggest a join between unrelated
       rows. A prefixed name (`order_id`, `customer_code`) does carry a hint and
       stays eligible. */
    const GENERIC_COLUMNS = ['id', 'code', 'name', 'status', 'type', 'created_at', 'updated_at']

    /* Join candidates for one member: a column of this table whose name also
       appears on another member, with a type that can be compared. Same name is
       the only evidence the panel has — it never reads rows to guess a
       relationship — so the reason says exactly that and nothing more. */
    function linkCandidates(columns, others, limit = 5) {
      const found = []
      for (const column of columns || []) {
        const name = String((column && column.name) || '').trim()
        if (!name) continue
        const folded = foldName(name)
        if (GENERIC_COLUMNS.includes(folded)) continue
        for (const other of others || []) {
          const otherName = String((other && other.table) || '')
          if (!otherName) continue
          for (const partner of other.columns || []) {
            if (foldName(partner && partner.name) !== folded) continue
            if (!typesJoin(column.type, partner.type)) continue
            found.push({
              table: otherName,
              column: String(partner.name || ''),
              fromColumn: name,
              reason: 'same',
            })
          }
        }
      }
      return found.slice(0, Math.max(0, limit))
    }

    function normalizeImportFolderPath(value) {
      if (typeof value !== 'string') return ''
      return value
        .trim()
        .split('/')
        .filter((part) => part.trim().length > 0)
        .join('/')
    }

    /**
     * One DBeaver workspace file as a tree. DBeaver's folders and connections
     * are stored as two ordered maps, with a connection naming its folder by
     * path. The scan has already expanded missing ancestors and legacy parent
     * links; the tree here keeps that order, puts child folders before the
     * direct connections, and drops folders that do not match an active filter.
     * Connections DBeaver saved at the root stay loose, so a workspace with no
     * folders still renders as the plain list it always was.
     */
    function dbeaverImportTree(source, needle) {
      const folders = []
      const byPath = new Map()
      const connections = ((source && source.connections) || []).filter(
        (item) => item && connectionMatches(item, needle),
      )
      const ensure = (rawPath) => {
        const path = normalizeImportFolderPath(rawPath)
        if (!path) return ''
        const parts = path.split('/')
        let parent = null
        for (let index = 0; index < parts.length; index += 1) {
          const current = parts.slice(0, index + 1).join('/')
          let node = byPath.get(current)
          if (!node) {
            node = { path: current, name: parts[index], parent, folders: [], items: [] }
            byPath.set(current, node)
            folders.push(node)
          }
          parent = current
        }
        return path
      }
      for (const entry of Array.isArray(source && source.folders) ? source.folders : []) {
        if (!entry || typeof entry !== 'object') continue
        const path = ensure(entry.path)
        if (path && typeof entry.name === 'string' && entry.name) byPath.get(path).name = entry.name
      }
      for (const item of connections) ensure(item.folder)
      const roots = []
      for (const node of folders) {
        if (node.parent && byPath.has(node.parent)) byPath.get(node.parent).folders.push(node)
        else roots.push(node)
      }
      const loose = []
      for (const item of connections) {
        const path = normalizeImportFolderPath(item.folder)
        if (path && byPath.has(path)) byPath.get(path).items.push(item)
        else loose.push(item)
      }
      const finish = (node) => {
        node.folders = node.folders.map(finish).filter(Boolean)
        node.allItems = node.items.concat(...node.folders.map((child) => child.allItems))
        if (needle && node.allItems.length === 0) return null
        return node
      }
      return { connections, folders: roots.map(finish).filter(Boolean), loose }
    }

    function importPickState(ids, selectedIds) {
      const candidates = Array.isArray(ids) ? ids : []
      if (candidates.length === 0) return 'empty'
      const chosen = Array.isArray(selectedIds) ? selectedIds : []
      const picked = candidates.filter((id) => chosen.includes(id)).length
      if (picked === 0) return 'none'
      return picked === candidates.length ? 'all' : 'some'
    }

    function nextImportSelection(selectedIds, ids) {
      const chosen = Array.isArray(selectedIds) ? selectedIds : []
      const candidates = Array.isArray(ids) ? ids : []
      if (candidates.length === 0) return chosen
      return candidates.every((id) => chosen.includes(id))
        ? chosen.filter((id) => !candidates.includes(id))
        : Array.from(new Set([...chosen, ...candidates]))
    }

    function ImportView(props) {
      const t = props.t
      const [state, setState] = React.useState({ status: 'loading', data: null, error: null })
      const [selected, setSelected] = React.useState([])
      const [busy, setBusy] = React.useState(false)
      const [filter, setFilter] = React.useState('')
      const [copiedReason, setCopiedReason] = React.useState(null)
      const [collapsed, setCollapsed] = React.useState([])
      const [renameDraft, setRenameDraft] = React.useState(null)
      const [renameBusy, setRenameBusy] = React.useState(false)
      const [renameError, setRenameError] = React.useState(null)

      React.useEffect(() => {
        let alive = true
        apiGet('/dbeaver/scan')
          .then((data) => {
            if (alive) setState({ status: 'ready', data, error: null })
          })
          .catch((error) => {
            if (alive) setState({ status: 'error', data: null, error: String((error && error.message) || error) })
          })
        return () => {
          alive = false
        }
      }, [])

      const existing = props.existingIds || []
      const all = state.data ? state.data.sources : []

      const toggle = (id) =>
        setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))

      const runImport = async () => {
        if (busy || renameBusy || renameDraft) return
        setBusy(true)
        try {
          const data = await apiPost('/dbeaver/import', { ids: selected })
          props.onImported(data)
        } catch (error) {
          setState((prev) => ({ ...prev, error: String((error && error.message) || error) }))
        } finally {
          setBusy(false)
        }
      }

      const beginRename = (file, item) => {
        if (busy || renameBusy || renameDraft) return
        setRenameDraft({ file, id: item.id, name: item.name || item.id })
        setRenameError(null)
      }

      const changeRename = (name) => setRenameDraft((prev) => (prev ? { ...prev, name } : prev))

      const cancelRename = () => {
        if (renameBusy) return
        setRenameDraft(null)
        setRenameError(null)
      }

      /* Rename the connection where DBeaver keeps it, then show the saved name in
         this scan. The import below rescans that file, so its new identifier is
         derived from this name without a second mapping to keep in sync. */
      const submitRename = async () => {
        if (!renameDraft || renameBusy || busy) return
        const target = renameDraft
        const name = target.name.trim()
        if (!name) {
          setRenameError(t('import.renameEmpty'))
          return
        }
        if (name.length > 64) {
          setRenameError(fmt(t('import.renameTooLong'), { n: 64 }))
          return
        }
        setRenameBusy(true)
        setRenameError(null)
        try {
          const data = await apiPost('/dbeaver/rename', { id: target.id, file: target.file, name })
          const savedName = (data && data.connection && data.connection.name) || name
          setState((prev) => {
            if (!prev.data) return prev
            return {
              ...prev,
              data: {
                ...prev.data,
                sources: (prev.data.sources || []).map((source) =>
                  source.file !== target.file
                    ? source
                    : {
                        ...source,
                        connections: (source.connections || []).map((item) =>
                          item.id === target.id ? { ...item, name: savedName } : item,
                        ),
                      },
                ),
              },
            }
          })
          setRenameDraft(null)
        } catch (error) {
          setRenameError(String((error && error.message) || error))
        } finally {
          setRenameBusy(false)
        }
      }

      const rename = {
        draft: renameDraft,
        busy: renameBusy,
        error: renameError,
        locked: busy || renameBusy,
        begin: beginRename,
        change: changeRename,
        cancel: cancelRename,
        submit: submitRename,
      }

      /* Copy the reason verbatim. It is the one thing on an unmappable row worth
         carrying away, and the button reports its own success for 1.6 s the same
         way the datasource card's copy button does, so a click is not silent. */
      const copyReason = async (id, reason) => {
        try {
          await copyText(String(reason || ''))
          setCopiedReason(id)
          setTimeout(() => setCopiedReason((prev) => (prev === id ? null : prev)), 1600)
        } catch (error) {
          setState((prev) => ({ ...prev, error: String((error && error.message) || error) }))
        }
      }

      const needle = filter.trim().toLowerCase()
      const files = (all || [])
        .map((source) => {
          const tree = dbeaverImportTree(source, needle)
          return { ...source, tree, connections: tree.connections }
        })
        .filter((source) => source.connections.length > 0)
      const totalConnections = (all || []).reduce((sum, source) => sum + (source.connections || []).length, 0)
      const visibleConnections = files.reduce((sum, source) => sum + source.connections.length, 0)

      /* Only what the filter currently shows, and only what can actually be
         imported: a row that is already in the registry can never be picked, so
         it must not hold the button in a half-selected state. */
      const pickable = files.reduce(
        (ids, source) =>
          ids.concat(
            source.connections
              .filter((item) => item.importable && item.alreadyImported !== true && !existing.includes(item.id))
              .map((item) => item.id),
          ),
        [],
      )
      const allPickState = importPickState(pickable, selected)
      const togglePick = (ids) => setSelected((prev) => nextImportSelection(prev, ids))
      const toggleAll = () => togglePick(pickable)
      const toggleFolder = (path) =>
        setCollapsed((prev) => (prev.includes(path) ? prev.filter((item) => item !== path) : [...prev, path]))

      if (state.status === 'loading') return h('div', { className: 'dbmcp-empty' }, t('loading'))
      if (state.status === 'error') {
        return h('div', { className: 'dbmcp-error' }, h('div', null, state.error))
      }

      return h(
        'div',
        { className: 'dbmcp-scan' },
        // The bar stays put while the list scrolls, so the action never leaves
        // the viewport no matter how many connections DBeaver knows about.
        h(
          'div',
          { className: 'dbmcp-scan-bar' },
          h(TextInput, {
            value: filter,
            placeholder: t('import.searchPlaceholder'),
            label: t('import.searchPlaceholder'),
            onChange: setFilter,
          }),
          h('span', { className: 'dbmcp-hint' }, fmt(t('import.matches'), { n: visibleConnections, total: totalConnections })),
          h(
            'label',
            { className: 'dbmcp-check dbmcp-scan-all' + (pickable.length === 0 ? ' is-off' : '') },
            h(ImportPick, { state: allPickState, disabled: pickable.length === 0, onChange: toggleAll }),
            h('span', null, pickable.length > 0 ? fmt(t('import.selectAllVisible'), { n: pickable.length }) : t('import.selectAll')),
          ),
          h(
            'button',
            { type: 'button', className: 'dbmcp-btn is-primary', disabled: busy || renameBusy || Boolean(renameDraft) || selected.length === 0, onClick: runImport },
            busy ? t('action.importing') : `${t('action.importSelected')} (${selected.length})`,
          ),
          /* Two counts with two meanings: the box counts what the filter shows,
             the button counts everything ticked — including rows picked before
             the filter was typed. Said out loud so 4 next to 2 reads as a fact. */
          selected.length > 0 && selected.length !== pickable.length
            ? h('span', { className: 'dbmcp-hint' }, fmt(t('import.selectionNote'), { all: selected.length, shown: pickable.length }))
            : null,
        ),
        h('p', { className: 'dbmcp-sub' }, t('import.body')),
        all.length === 0
          ? h(
              'div',
              { className: 'dbmcp-empty' },
              h('strong', null, t('import.empty')),
              h(
                'p',
                null,
                state.data.roots.join(' · '),
              ),
            )
          : visibleConnections === 0
            ? h('div', { className: 'dbmcp-empty' }, t('import.noMatch'))
            : files.map((source) =>
              h(
                'div',
                { key: source.file },
                h(Card, { title: t('import.file'), aside: source.credentialsFound ? t('import.credentialsFound') : t('import.credentialsMissing') },
                  h('div', { className: 'dbmcp-scan-file' }, source.file),
                  h(
                    'div',
                    { className: 'dbmcp-scan-tree' },
                    source.tree.folders.map((node) =>
                      h(ImportFolderNode, {
                        key: node.path,
                        t,
                        node,
                        selected,
                        existing,
                        pickableIds: pickable,
                        collapsed,
                        onTogglePick: togglePick,
                        onToggleCollapse: toggleFolder,
                        copiedReason,
                        file: source.file,
                        rename,
                        toggle,
                        copyReason,
                      }),
                    ),
                    source.tree.loose.length > 0
                      ? h(
                          'ul',
                          { className: 'dbmcp-list dbmcp-scan-list' },
                          source.tree.loose.map((item) =>
                            h(ImportRow, {
                              key: item.id,
                              t,
                              item,
                              selected,
                              existing,
                              copiedReason,
                              file: source.file,
                              rename,
                              toggle,
                              copyReason,
                            }),
                          ),
                        )
                      : null,
                  ),
                ),
              ),
            ),
      )
    }

    /** Checkbox with a third, visual-only state: `some` paints the dash and
       exposes aria-checked="mixed"; a click is always the caller's decision. */
    function ImportPick(props) {
      const ref = React.useRef(null)
      React.useEffect(() => {
        if (ref.current) ref.current.indeterminate = props.state === 'some'
      }, [props.state])
      return h('input', {
        ref,
        type: 'checkbox',
        className: props.className,
        checked: props.state === 'all',
        disabled: props.disabled === true,
        title: props.title,
        'aria-label': props.label,
        'aria-checked': props.state === 'some' ? 'mixed' : props.state === 'all' ? 'true' : 'false',
        onChange: props.onChange,
      })
    }

    function ImportRow(props) {
      const { t, item, selected, existing, copiedReason, toggle, copyReason } = props
      const rename = props.rename
      const duplicate = item.alreadyImported === true
      const taken = duplicate || existing.includes(item.id)
      /* "Unmappable" is its own case: the row has no target and nothing to
         import, only the reason the Host refused it. */
      const unmappable = !item.importable && !duplicate && Boolean(item.reason)
      const editing = Boolean(rename && rename.draft && rename.draft.file === props.file && rename.draft.id === item.id)
      const renameBlocked = Boolean(rename && (rename.busy || rename.locked || rename.draft))
      const nameNode = editing
        ? h(
            'form',
            {
              className: 'dbmcp-item-rename dbmcp-import-rename',
              onSubmit: (event) => {
                event.preventDefault()
                void rename.submit()
              },
            },
            h(TextInput, {
              value: rename.draft.name,
              placeholder: t('import.renamePlaceholder'),
              title: t('import.renameHint'),
              autoFocus: true,
              disabled: rename.busy || rename.locked,
              onChange: rename.change,
              onKeyDown: (event) => {
                if (event.key !== 'Escape') return
                event.preventDefault()
                rename.cancel()
              },
            }),
            h(
              'button',
              { type: 'submit', className: 'dbmcp-btn is-small is-primary', disabled: rename.busy || rename.locked },
              rename.busy ? t('action.saving') : t('group.save'),
            ),
            h(
              'button',
              { type: 'button', className: 'dbmcp-btn is-small', disabled: rename.busy, onClick: rename.cancel },
              t('group.cancel'),
            ),
          )
        : h(
            'span',
            {
              className: rename && rename.begin ? 'is-renamable' : undefined,
              title: rename && rename.begin ? t('import.renameHint') : undefined,
              onDoubleClick: rename && rename.begin ? () => rename.begin(props.file, item) : undefined,
            },
            item.name || item.id,
          )
      return h(
        'li',
        { className: 'dbmcp-item' + (duplicate ? ' is-taken' : ''), key: item.id },
        h(
          'div',
          { className: 'dbmcp-item-main' },
          h(
            'div',
            { className: 'dbmcp-item-name' },
            item.importable
              ? h('input', {
                  type: 'checkbox',
                  checked: selected.includes(item.id),
                  disabled: taken,
                  title: duplicate ? t('import.already') : undefined,
                  'aria-label': item.name || item.id,
                  onChange: () => toggle(item.id),
                })
              : null,
            nameNode,
            item.kind ? h('span', { className: 'dbmcp-pill' }, item.kind) : null,
            duplicate ? h('span', { className: 'dbmcp-pill' }, t('import.already')) : null,
            !editing && rename && rename.begin
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small is-plain dbmcp-import-rename-btn',
                    title: t('import.renameHint'),
                    disabled: renameBlocked,
                    onClick: (event) => {
                      event.stopPropagation()
                      rename.begin(props.file, item)
                    },
                  },
                  t('import.rename'),
                )
              : null,
          ),
          editing ? h('div', { className: 'dbmcp-hint dbmcp-import-rename-note' }, t('import.renameNote')) : null,
          editing && rename.error
            ? h('div', { className: 'dbmcp-probe is-error dbmcp-import-rename-error', role: 'alert' }, rename.error)
            : null,
          h(
            'div',
            { className: 'dbmcp-item-target' + (unmappable ? ' dbmcp-item-reason' : '') },
            duplicate
              ? t('import.alreadyAs').replace('{name}', item.duplicateName || item.duplicateId || '')
              : unmappable
                ? h('span', { className: 'dbmcp-item-reason-text' }, item.reason)
                : [item.target, item.user].filter(Boolean).join(' · '),
            /* A row that could not be mapped exists only because of its reason,
               and that reason is the input to a bug report or a config fix —
               retyping an "incomplete host/database in the DBeaver entry
               (host=…, url=…)" by hand is exactly what this button is for. It
               sits beside the text, not under it, so a long JDBC URL does not
               push it out of sight. */
            unmappable
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small is-plain',
                    title: t('import.copyReasonHint'),
                    onClick: (event) => {
                      event.stopPropagation()
                      void copyReason(item.id, item.reason)
                    },
                  },
                  copiedReason === item.id ? t('import.copied') : t('import.copyReason'),
                )
              : null,
          ),
          duplicate
            ? null
            : h(
                'div',
                { className: 'dbmcp-item-target' },
                item.importable ? (item.hasPassword ? t('sources.hasPassword') : t('sources.noPassword')) : '',
              ),
        ),
      )
    }

    /** A folder DBeaver knows about. The pick list is computed from the rows
       currently eligible inside this folder and its descendants, so "some"
       never counts a row that is hidden by the filter or already imported. */
    function ImportFolderNode(props) {
      const { t, node } = props
      const pickable = node.allItems.filter((item) => props.pickableIds.includes(item.id)).map((item) => item.id)
      const state = importPickState(pickable, props.selected)
      const folded = props.collapsed.includes(node.path)
      const name = node.name || node.path
      return h(
        'section',
        { className: 'dbmcp-scan-folder', 'data-path': node.path },
        h(
          'header',
          { className: 'dbmcp-group-head dbmcp-import-folder-head' },
          h(ImportPick, {
            className: 'dbmcp-group-pick',
            state,
            disabled: pickable.length === 0,
            title: pickable.length === 0 ? t('import.groupNone') : t('import.groupPick'),
            label: `${t('import.groupPick')}: ${node.path}`,
            onChange: () => props.onTogglePick(pickable),
          }),
          h('button', {
            type: 'button',
            className: 'dbmcp-fold' + (folded ? '' : ' is-open'),
            'aria-expanded': !folded,
            'aria-label': name,
            title: folded ? t('group.expand') : t('group.collapse'),
            onClick: () => props.onToggleCollapse(node.path),
          }),
          h('span', { className: 'dbmcp-group-name' }, name),
          h('span', { className: 'dbmcp-hint' }, t('group.count').replace('{n}', String(node.allItems.length))),
        ),
        folded
          ? null
          : h(
              'div',
              { className: 'dbmcp-scan-folder-body' },
              node.folders.map((child) => h(ImportFolderNode, { ...props, key: child.path, node: child })),
              node.items.length > 0
                ? h(
                    'ul',
                    { className: 'dbmcp-list dbmcp-scan-list' },
                    node.items.map((item) =>
                      h(ImportRow, {
                        key: item.id,
                        t,
                        item,
                        selected: props.selected,
                        existing: props.existing,
                        copiedReason: props.copiedReason,
                        file: props.file,
                        rename: props.rename,
                        toggle: props.toggle,
                        copyReason: props.copyReason,
                      }),
                    ),
                  )
                : null,
            ),
      )
    }

    /** P7: read-only structure browser. Only lists tables and columns. */
    function SchemaView(props) {
      const { t, source, onBack } = props
      const [tables, setTables] = React.useState(null)
      // Every schema the catalog named, including the ones whose tables did not
      // fit under the list limit. Without this the tree silently showed only
      // what survived, and a schema past the cut looked like it did not exist.
      const [schemas, setSchemas] = React.useState([])
      const [cut, setCut] = React.useState({ truncated: false, total: 0 })
      // A table is identified by schema + name: the same name can live in two
      // schemas, and describe_table needs the schema to find the right one.
      const [picked, setPicked] = React.useState(null)
      const [detail, setDetail] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(true)
      const [filter, setFilter] = React.useState('')
      /* The column grid has a search of its own, separate from the table-name
         filter on the left: a table can be found by name and still have sixty
         columns, and narrowing one must not narrow the other. It belongs to
         the table that was picked, so choosing another table clears it. */
      const [columnFilter, setColumnFilter] = React.useState('')
      /* Which groups are open, by schema name. Empty is the welcome state: the
         page opens with every group shut, because the rail's job on arrival is to
         list the schemas, and a catalogue can hold more tables than anyone wants
         to scroll past. What the reader opens is remembered per source, so the
         next visit starts where the last one ended. */
      const [opened, setOpened] = React.useState(() => readSchemaOpen(source.id))
      const isOpen = (schema) => opened.includes(schema)
      const toggleGroup = (schema) => {
        const next = opened.includes(schema) ? opened.filter((name) => name !== schema) : opened.concat(schema)
        setOpened(next)
        writeSchemaOpen(source.id, next)
      }
      /* A different source is a different catalogue: its fold state is its own. */
      React.useEffect(() => {
        setOpened(readSchemaOpen(source.id))
      }, [source.id])
      // null means "the server's default cap". A number is a deliberate "list
      // everything", which is why the button disables itself while one is set.
      const [limit, setLimit] = React.useState(null)

      const refresh = React.useCallback(async () => {
        const query = [`datasource=${encodeURIComponent(source.id)}`]
        if (limit) query.push(`limit=${limit}`)
        const data = await apiGet(`/schema?${query.join('&')}`)
        if (!data.ok) {
          const failure = data.error || {}
          const error = new Error(failure.message || t('schema.error'))
          error.payload = failure
          throw error
        }
        return data
      }, [source.id, t, limit])

      React.useEffect(() => {
        let alive = true
        setBusy(true)
        ;(async () => {
          try {
            const data = await refresh()
            if (alive) {
              setTables(data.tables || [])
              setSchemas(Array.isArray(data.schemas) ? data.schemas.map((name) => String(name)) : [])
              setCut({
                truncated: data.truncated === true,
                total: typeof data.total === 'number' ? data.total : (data.tables || []).length,
              })
              setError(null)
            }
          } catch (failure) {
            if (!alive) return
            const payload = (failure && failure.payload) || {}
            setError(failureText(t, payload, (failure && failure.message) || ''))
            setTables([])
            setSchemas([])
            setCut({ truncated: false, total: 0 })
          } finally {
            if (alive) setBusy(false)
          }
        })()
        return () => {
          alive = false
        }
      }, [refresh])

      const pickedSchema = picked ? picked.schema || '' : ''
      const pickedName = picked ? picked.name : ''

      React.useEffect(() => {
        setColumnFilter('')
        if (!picked) {
          setDetail(null)
          return undefined
        }
        let alive = true
        setDetail({ loading: true })
        ;(async () => {
          try {
            const schemaPart = picked.schema ? `&schema=${encodeURIComponent(picked.schema)}` : ''
            const data = await apiGet(
              `/schema?datasource=${encodeURIComponent(source.id)}&table=${encodeURIComponent(picked.name)}${schemaPart}`,
            )
            if (alive) setDetail(data)
          } catch (failure) {
            const payload = (failure && failure.payload) || {}
            if (alive) setDetail({ ok: false, error: { message: payload.error || String((failure && failure.message) || failure) } })
          }
        })()
        return () => {
          alive = false
        }
      }, [pickedSchema, pickedName, source.id])

      const groups = React.useMemo(() => groupTables(tables), [tables])

      // Groups to draw: the tables that came back, plus a header for every
      // schema the catalog named but whose tables fell past the reply limit.
      const groupsWithEmpties = React.useMemo(() => mergeSchemaGroups(groups, schemas), [groups, schemas])

      const needle = filter.trim().toLowerCase()
      const visible = filterSchemaGroups(groupsWithEmpties, needle)
      const visibleCount = visible.reduce((sum, [, items]) => sum + items.length, 0)
      const columnShown = detail && Array.isArray(detail.columns) ? filterColumns(detail.columns, columnFilter) : []
      const groupLabel = (schema) => (schema ? schema : t('schema.defaultSchema'))

      const side = h(
        'div',
        { className: 'dbmcp-schema-side' },
        h(
          'div',
          { className: 'dbmcp-schema-head' },
          h('span', null, fmt(t('schema.tables'), { n: tables ? tables.length : 0 })),
          visible.length > 0
            ? h('span', { className: 'dbmcp-hint' }, fmt(t('schema.schemas'), { n: visible.length }))
            : null,
          needle ? h('span', { className: 'dbmcp-hint' }, fmt(t('schema.matching'), { n: visibleCount })) : null,
        ),
        h(TextInput, {
          value: filter,
          placeholder: t('schema.search'),
          label: t('schema.search'),
          onChange: setFilter,
        }),
        h(
          'div',
          { className: 'dbmcp-schema-scope' },
          /* The page opens with every group shut, which is the point, but a
             catalogue with twenty schemas then asks for twenty clicks to read
             one table of each. These two are the same move over the whole tree:
             shut every group, or open every one the filter left on screen. An
             id already in the asked-for state is left alone, so the result is
             the stated one rather than a toggle of whichever group differed. */
          visible.length > 1
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small is-plain dbmcp-schema-fold',
                  title: t('schema.foldAllHint'),
                  disabled: visible.every(([schema]) => !isOpen(schema)),
                  onClick: () => {
                    setOpened([])
                    writeSchemaOpen(source.id, [])
                  },
                },
                t('schema.foldAll'),
              )
            : null,
          visible.length > 1
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small is-plain',
                  title: t('schema.unfoldAllHint'),
                  disabled: visible.every(([schema]) => isOpen(schema)),
                  onClick: () => {
                    /* Only the groups on screen: a search that half the tree
                       fails must not open what it hid, or the fold state would
                       describe a list the reader never saw. */
                    const next = opened.slice()
                    for (const [schema] of visible) if (!next.includes(schema)) next.push(schema)
                    setOpened(next)
                    writeSchemaOpen(source.id, next)
                  },
                },
                t('schema.unfoldAll'),
              )
            : null,
          cut.truncated
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small is-plain dbmcp-schema-all',
                  disabled: limit !== null,
                  onClick: () => setLimit(5000),
                },
                limit === null ? t('schema.showAll') : t('schema.showingAll'),
              )
            : null,
        ),
        cut.truncated
          ? h('div', { className: 'dbmcp-hint dbmcp-schema-truncated' }, fmt(t('schema.truncated'), { shown: tables ? tables.length : 0, total: cut.total }))
          : null,
        visible.length === 0
          ? h('div', { className: 'dbmcp-empty' }, needle ? t('schema.noMatch') : t('schema.empty'))
          : h(
                'div',
                { className: 'dbmcp-schema-groups' },
                visible.map(([schema, items]) => {
                  const open = isOpen(schema)
                  return h(
                    'section',
                    { key: `group-${schema || '_'}`, className: 'dbmcp-schema-group' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dbmcp-schema-group-head',
                        'aria-expanded': open ? 'true' : 'false',
                        onClick: () => toggleGroup(schema),
                      },
                      h('span', { className: 'dbmcp-schema-caret', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
                      h('span', { className: 'dbmcp-schema-group-name', title: groupLabel(schema) }, groupLabel(schema)),
                      h('span', { className: 'dbmcp-hint' }, String(items.length)),
                    ),
                    open
                      ? items.length === 0
                        ? h('div', { className: 'dbmcp-empty dbmcp-schema-cut' }, t('schema.cutOff'))
                        : h(
                            'ul',
                            { className: 'dbmcp-schema-tables' },
                            items.map((table) => {
                              const active = pickedName === table.name && pickedSchema === (table.schema || '')
                              return h(
                                'li',
                                { key: `${table.schema || ''}.${table.name}` },
                                h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'dbmcp-schema-table' + (active ? ' is-active' : ''),
                                    onClick: () => setPicked({ schema: table.schema || '', name: table.name }),
                                  },
                                  h('span', { className: 'dbmcp-schema-name', title: table.name }, table.name),
                                  table.type ? h('span', { className: 'dbmcp-pill' }, table.type) : null,
                                ),
                              )
                            }),
                          )
                      : null,
                  )
                }),
              ),
      )

      let content
      if (busy && !tables) {
        content = h('div', { className: 'dbmcp-empty' }, t('schema.loading'))
      } else if (error) {
        content = h('div', { className: 'dbmcp-error' }, h('div', null, t('schema.error')), h('code', null, error))
      } else {
        content = h(
          'div',
          { className: 'dbmcp-schema' },
          side,
          h(
            'div',
            { className: 'dbmcp-schema-main' },
            !picked
              ? h('div', { className: 'dbmcp-empty' }, t('schema.pick'))
              : detail && detail.loading
                ? h('div', { className: 'dbmcp-empty' }, t('schema.loading'))
                : detail && detail.ok === false
                  ? h(
                      'div',
                      { className: 'dbmcp-error' },
                      h('code', null, (detail.error && detail.error.message) || t('schema.error')),
                    )
                  : detail && detail.ok
                    ? h(
                        'div',
                        null,
                        h(
                          'div',
                          { className: 'dbmcp-schema-head' },
                          h(
                            'span',
                            { className: 'dbmcp-schema-title', title: pickedSchema ? `${pickedSchema}.${detail.table}` : detail.table },
                            pickedSchema ? `${pickedSchema}.${detail.table}` : detail.table,
                          ),
                          h('span', { className: 'dbmcp-hint' }, fmt(t('schema.columns'), { n: (detail.columns || []).length })),
                        ),
                        /* One field over the grid for the columns of this table.
                           The name is the obvious key, but a reader looking for
                           every timestamp column types the type; matching name or
                           type without case is the rule `filterColumns` keeps. */
                        h(
                          'div',
                          { className: 'dbmcp-schema-colfilter' },
                          h(TextInput, {
                            value: columnFilter,
                            placeholder: t('schema.columnSearch'),
                            label: t('schema.columnSearch'),
                            onChange: setColumnFilter,
                          }),
                        ),
                        columnShown.length === 0
                          ? h('div', { className: 'dbmcp-empty' }, t('schema.noColumnMatch'))
                          : h(
                              'div',
                              { className: 'dbmcp-schema-tablewrap' },
                              h(
                                'table',
                                { className: 'dbmcp-schema-tablegrid' },
                                h(
                                  'thead',
                                  null,
                                  h(
                                    'tr',
                                    null,
                                    h('th', null, t('schema.column')),
                                    h('th', null, t('schema.type')),
                                    h('th', null, t('schema.nullable')),
                                    h('th', null, t('schema.default')),
                                    h('th', null, t('schema.pk')),
                                  ),
                                ),
                                h(
                                  'tbody',
                                  null,
                                  columnShown.map((column) =>
                                    h(
                                      'tr',
                                      { key: column.name },
                                      h('td', null, column.name),
                                      h('td', { className: 'dbmcp-mono' }, column.type || ''),
                                      h('td', null, column.nullable ? t('schema.yes') : t('schema.no')),
                                      h('td', { className: 'dbmcp-mono' }, column.default === null || column.default === undefined ? '' : String(column.default)),
                                      h('td', null, column.primaryKey ? '●' : ''),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                        h('div', { className: 'dbmcp-hint dbmcp-schema-note' }, t('schema.readonlyNote')),
                      )
                    : null,
          ),
        )
      }

      return h('div', { className: 'dbmcp-schema-wrap' }, content)
    }

    function crumbLabel(t, view) {
      if (view.mode === 'schema' && view.source) return view.source.name || view.source.id
      if (view.mode === 'create') return t('action.new')
      if (view.mode === 'edit' && view.source) return fmt(t('form.edit'), { name: view.source.name || view.source.id })
      if (view.mode === 'import') return t('action.import')
      return t('panel.title')
    }

    function Breadcrumbs({ t, trail }) {
      const items = []
      trail.forEach((step, index) => {
        if (index > 0) items.push(h('span', { key: `sep-${index}`, className: 'dbmcp-crumb-sep' }, '/'))
        if (typeof step.onSelect === 'function') {
          items.push(
            h('button', { key: `step-${index}`, type: 'button', className: 'dbmcp-crumb', onClick: step.onSelect }, step.label),
          )
        } else {
          items.push(h('span', { key: `step-${index}`, className: 'dbmcp-crumb is-current' }, step.label))
        }
      })
      return h('nav', { className: 'dbmcp-crumbs', 'aria-label': t('panel.title') }, items)
    }

    /**
     * The global write switch, drawn where the sources are listed.
     *
     * It used to sit in the diagnostics card, reading as one more fact among
     * facts; it then moved to the status strip and finally here, in the list
     * card's title row next to the group form — the same row as the sources it
     * governs. Renders nothing when the panel hands it no handler, so a
     * read-only host cannot show a switch that would do nothing.
     */
    function WriteSwitch(props) {
      const { t, allowWrite, busy, onWrite } = props
      if (typeof onWrite !== 'function') return null
      const on = allowWrite === true
      return h(
        'span',
        { className: 'dbmcp-list-write' },
        h(Switch, {
          checked: on,
          title: t('write.hint'),
          disabled: busy === true,
          onChange: (next) => onWrite(next),
        }),
        h('span', { className: 'dbmcp-list-write-label' }, on ? t('write.on') : t('write.off')),
      )
    }

    /**
     * One configuration problem in the viewer's language.
     *
     * The host sends a stable `code` plus an English `message`; the code is what
     * the dictionary can translate, and the message is the fallback for a code
     * this build has never heard of (an older page against a newer host).
     */
    function problemText(t, problem) {
      const code = String((problem && problem.code) || '')
      if (code === 'kind.unknown') return t('problem.kindUnknown')
      if (code === 'file.missing') return t('problem.fileMissing')
      if (code === 'host.missing') return t('problem.hostMissing')
      if (code === 'port.invalid') return t('problem.portInvalid')
      if (code === 'oracle.target') return t('problem.oracleTarget')
      if (code === 'database.missing') return t('problem.databaseMissing')
      if (code === 'secret.broken') return t('problem.secretBroken')
      if (code === 'probe.failed') return t('problem.probeFailed')
      if (code === 'registry.invalid') return t('problem.registryInvalid')
      if (code === 'registry.shape') return t('problem.registryShape')
      if (code === 'settings.invalid') return t('problem.settingsInvalid')
      if (code === 'secrets.invalid') return t('problem.secretsInvalid')
      return String((problem && problem.message) || '')
    }

    /**
     * Where a problem lives, for the row's label.
     *
     * A problem that belongs to a source names the source and opens it. A
     * problem that belongs to a file has no source to open — the fix is on
     * disk — so it names the file it is about and stays a plain label.
     */
    function problemWhere(t, problem) {
      const code = String((problem && problem.code) || '')
      if (code === 'registry.invalid' || code === 'registry.shape') return t('problem.whereRegistry')
      if (code === 'settings.invalid') return t('problem.whereSettings')
      if (code === 'secrets.invalid') return t('problem.whereSecrets')
      return String((problem && (problem.name || problem.id)) || '')
    }

    /** The configuration errors of one source, in code order, without the ones shown elsewhere. */
    function sourceErrors(source) {
      if (!source || !Array.isArray(source.problems)) return []
      return source.problems.filter((problem) => problem && problem.level === 'error')
    }

    /**
     * Everything wrong with the stored configuration, on the page as it opens.
     *
     * A source with no database name, an unknown type or a password that no
     * longer opens used to be silent until somebody pressed Test — and the
     * failing row was the only evidence. The banner says it before any click, and
     * a name in it opens that source for editing.
     */
    function ProblemsCard(props) {
      const { t, report, onSelect } = props
      if (!report || !Array.isArray(report.rows)) return null
      const errors = report.rows.filter((row) => row && row.level === 'error')
      /* Warnings (a failed last probe) already sit on their own row; repeating
         them here would double every red line. */
      if (errors.length === 0) return null
      return h(
        'div',
        { className: 'dbmcp-problems' },
        h(
          'div',
          { className: 'dbmcp-problems-head' },
          h('span', { className: 'dbmcp-fail-tri', 'aria-hidden': 'true' }, '⚠'),
          h(
            'span',
            { className: 'dbmcp-problems-title' },
            fmt(t('problems.title'), { n: String(errors.length) }),
          ),
          h('span', { className: 'dbmcp-hint' }, t('problems.hint')),
        ),
        h(
          'ul',
          { className: 'dbmcp-problems-list' },
          errors.map((row, index) => {
            /* A row with no source behind it (a file that will not parse) is
               not openable, so it is drawn as plain text instead of a button
               that would do nothing when pressed. */
            const openable = Boolean(row.id) && typeof onSelect === 'function'
            return h(
              'li',
              { key: `${row.id || row.code}-${index}`, className: 'dbmcp-problem' },
              openable
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-problem-where',
                      title: t('problems.openHint'),
                      onClick: () => onSelect(row.id),
                    },
                    problemWhere(t, row),
                  )
                : h('span', { className: 'dbmcp-problem-where is-plain' }, problemWhere(t, row)),
              h('span', { className: 'dbmcp-problem-text' }, problemText(t, row)),
            )
          }),
        ),
      )
    }

  /* Names in the strip are a hint, not an inventory. Five failing sources used
     to spell every name out, and the counters pill grew past the card edge and
     spilled out of the page. Three names plus "+N" is enough to recognise the
     set, and the tooltip carries the whole list for the case where it is not. */
  const FAILING_NAMES_SHOWN = 3

  function failedNameList(sources) {
    return sources.map((source) => source.name || source.id).filter(Boolean)
  }

  function failedNamesLabel(t, sources) {
    const names = failedNameList(sources)
    const shown = names.slice(0, FAILING_NAMES_SHOWN).join(', ')
    const rest = Math.max(names.length - FAILING_NAMES_SHOWN, 0)
    const body = rest > 0 ? t('status.failingMore').replace('{names}', shown).replace('{n}', String(rest)) : shown
    return t('status.failingNames').replace('{names}', body)
  }

  /** Quiet strip above the list: bridge health, totals, filters and search. */
  function StatusStrip(props) {
    const { t, data, sources, failedSources, groupNames, filter, setFilter, query, setQuery } = props
    if (!data) return null
    const mcpReady = Boolean(data.mcp && data.mcp.phase === 'ready')
    const failed = failedSources.length
    const healthy = Math.max(sources.length - failed, 0)
    const chips = [{ id: 'all', label: t('filter.all'), count: sources.length }]
    for (const name of groupNames) {
      const count = sources.filter((source) => String(source.group || '').trim() === name).length
      chips.push({ id: 'group:' + name, label: name, count })
    }
    const loose = sources.filter((source) => !String(source.group || '').trim()).length
    if (loose > 0) chips.push({ id: 'group:', label: t('group.unassigned'), count: loose })
    /* The failure chip outlives its own count. When the last failing source
       turns healthy the filter is still `failed`, and dropping the chip left an
       empty list with no chip pressed: the reader could not see what was
       filtering the rows out, or click it off. Keeping it while chosen leaves
       one pressed chip whose "0" explains the empty list. */
    if (failed > 0 || filter === 'failed') {
      chips.push({ id: 'failed', label: t('filter.failed'), count: failed, warn: true })
    }
    return h(
      'div',
      { className: 'dbmcp-status' },
      h(
        'div',
        { className: 'dbmcp-status-row' },
        h('span', { className: 'dbmcp-dot ' + (mcpReady ? 'is-ok' : 'is-error') }),
        h('span', { className: 'dbmcp-status-label' }, mcpReady ? t('status.mcpOk') : t('status.mcpDown')),
        h(
          'span',
          { className: 'dbmcp-stats' },
          h('span', { className: 'dbmcp-stat' }, t('status.total').replace('{n}', String(sources.length))),
          h('span', { className: 'dbmcp-stat-sep' }),
          h(
            'span',
            { className: 'dbmcp-stat is-ok' },
            t('status.healthy').replace('{n}', String(healthy)),
          ),
          failed > 0 ? h('span', { className: 'dbmcp-stat-sep' }) : null,
          failed > 0
            ? h(
                'span',
                { className: 'dbmcp-stat is-error', title: failedNameList(failedSources).join(', ') },
                t('status.failing').replace('{n}', String(failed)),
                ' ',
                failedNamesLabel(t, failedSources),
              )
            : null,
        ),
        h('span', { className: 'dbmcp-status-spacer' }),
        h('div', { className: 'dbmcp-status-search' }, h(TextInput, {
          value: query,
          onChange: setQuery,
          placeholder: t('sources.searchPlaceholder'),
          title: t('sources.searchPlaceholder'),
        })),
      ),
      h(
        'div',
        { className: 'dbmcp-status-row is-filters' },
        h(
          'div',
          { className: 'dbmcp-chips' },
          chips.map((chip) =>
            h(
              'button',
              {
                key: chip.id,
                type: 'button',
                className: 'dbmcp-chip' + (filter === chip.id ? ' is-active' : '') + (chip.warn ? ' is-warn' : ''),
                'aria-pressed': filter === chip.id,
                onClick: () => setFilter(filter === chip.id ? 'all' : chip.id),
              },
              chip.warn ? h('span', { className: 'dbmcp-chip-icon', 'aria-hidden': 'true' }, '⚠') : null,
              chip.label,
              h('span', { className: 'dbmcp-chip-count' }, String(chip.count)),
            ),
          ),
        ),
      ),
    )
  }

  function MainPanel() {
      const service = useLocale()
      const palette = useThemePalette()
      const t = React.useMemo(() => (service ? service.bind(NS) : (key) => key), [service])
      const [state, setState] = React.useState({ status: 'loading', data: null, error: null })
      const [busy, setBusy] = React.useState(false)
      /* The panel comes back where it was left: the remembered tab is checked
         against the tabs that actually exist, and a sub-view that belongs to one
         datasource (the structure browser, the edit form) opens its own tab
         instead of guessing which row the reader meant. */
      const [view, setView] = React.useState(() => {
        const saved = String(readPanel().tab || '')
        if (!TABS.some((entry) => entry.id === saved)) return { mode: 'list' }
        return { mode: saved }
      })
      const tab = tabOfMode(view.mode)
      const [notice, setNotice] = React.useState(null)
      const [probing, setProbing] = React.useState(null)
      const [pendingDelete, setPendingDelete] = React.useState(null)
      /* The one widening waiting for its typed word: `{kind, word, title, lines,
         run}`, or null. Kept in page state rather than in a modal so the card
         that owns the control draws the prompt in place, where the reader was
         already looking. */
      const [pendingDanger, setPendingDanger] = React.useState(null)
      const [selected, setSelected] = React.useState([])
      const [bulkGroup, setBulkGroup] = React.useState('')
      const [pendingBulkDelete, setPendingBulkDelete] = React.useState(false)
      const [groupDraft, setGroupDraft] = React.useState('')
      const [editingGroup, setEditingGroup] = React.useState(null)
      const [pendingGroupDelete, setPendingGroupDelete] = React.useState(null)
      const [dragIds, setDragIds] = React.useState([])
      const [dropMark, setDropMark] = React.useState(null)
      const [renamingSource, setRenamingSource] = React.useState(null)
      /* The typed boxes come back filled: the search text, the filter chip, the
         folded groups, the datasource picked on each page and the trace form.
         `remember` writes the new value and hands it to the setter, so one line
         both updates the screen and the memory. */
      const savedPanel = readPanel()
      const remember = (key, setter) => (value) => {
        setter(value)
        writePanel({ [key]: value })
      }
      const [query, setQuery] = React.useState(() => String(savedPanel.query || ''))
      const [filter, setFilter] = React.useState(() => String(savedPanel.filter || 'all'))
      const [copiedId, setCopiedId] = React.useState(null)
      const [copiedEndpoint, setCopiedEndpoint] = React.useState(false)
      const [copiedChip, setCopiedChip] = React.useState(null)
      const [collapsed, setCollapsed] = React.useState(() =>
        Array.isArray(savedPanel.collapsed) ? savedPanel.collapsed.map((name) => String(name)) : [],
      )

      const rememberCollapsed = (next) => {
        setCollapsed(next)
        writePanel({ collapsed: next })
      }

      const toggleFolded = (name) => {
        const key = String(name)
        const next = collapsed.includes(key) ? collapsed.filter((item) => item !== key) : collapsed.concat([key])
        rememberCollapsed(next)
      }

      /** Switching a tab only swaps the card below; the chrome never moves. */
      const selectTab = (id) => {
        setView({ mode: id })
      }

      const backToChat = () => {
        const layout = layoutService
        if (!layout || typeof layout.selectPanel !== 'function') return
        try {
          layout.selectPanel(null)
        } catch (error) {
          /* older shells may not expose selectPanel; staying on the panel is fine */
        }
      }
      /* The standalone page is a second server on a second port, started by the
         host on demand. The panel asks for its address and then opens it; the
         route answers with the same address on a second click, so this never
         starts a duplicate. */
      const [webUiBusy, setWebUiBusy] = React.useState(false)
      const [webUiError, setWebUiError] = React.useState(null)
      const [webUiOccupied, setWebUiOccupied] = React.useState(null)
      const [webUiNotice, setWebUiNotice] = React.useState(null)
      const openStandaloneUi = async (takeOver) => {
        setWebUiBusy(true)
        setWebUiError(null)
        if (!takeOver) {
          setWebUiOccupied(null)
          setWebUiNotice(null)
        }
        try {
          const data = await apiPost('/ui/start', takeOver ? { takeOver: true } : {})
          if (!data || data.ok === false || !data.url) {
            setWebUiError(
              fmt(t('header.webUiFailed'), {
                reason: messageOf(data, 200),
              }),
            )
            return
          }
          if (data.replaced) {
            setWebUiOccupied(null)
            setWebUiNotice(
              fmt(t('header.webUiTakenOver'), {
                pid: data.replaced.pid,
                url: data.replaced.url,
              }),
            )
          }
          /* The host already asked the OS browser to open it; this window is
             only a fallback for the case where that did not happen. */
          if (data.opened !== true) window.open(data.url, '_blank', 'noreferrer')
        } catch (error) {
          const payload = error && error.payload
          if (payload && payload.code === 'already_running') {
            setWebUiOccupied({
              pid: payload.pid == null ? '?' : payload.pid,
              url: payload.url || '',
            })
            setWebUiError(null)
          } else {
            setWebUiError(fmt(t('header.webUiFailed'), { reason: messageOf(payload, 500) }))
          }
        } finally {
          setWebUiBusy(false)
        }
      }
      /* How many rows a page holds before anyone says otherwise. The Host caps a
         read at 200, so the options stop well short of it: a reader who wants
         more than a hundred audit lines on one screen is reading a file, not a
         panel. */
      const AUDIT_PAGE_DEFAULT = 12
      const AUDIT_PAGE_SIZES = [12, 25, 50, 100]
      /* How much of a running install the page shows: the tail is what matters
         (pip's last word is the reason), and an unbounded log would push the
         rows it belongs to off the card. */
      const SETUP_LOG_VIEW = 40
      const [settings, setSettings] = React.useState(null)
      /* What the reader asked for, not what came back: the filters live in one
         object so a request is built from one place and `auditParams` stays
         pure. The answer is kept beside them. The page size rides with the
         filters because a request is built from this one object. */
      const [auditQuery, setAuditQuery] = React.useState({ query: '', outcome: '', client: '', limit: AUDIT_PAGE_DEFAULT })
      /* `entries` is the page on screen; `total` is every line in the file and
         `matched` is what the filters admit. `offset` is where this page starts
         in the filtered log and `limit` is how many lines a page holds — the
         card draws its counter from the two. `error` is a read failure from the
         host — without it an unreadable log looks exactly like an empty one.
         `segments` is every file the answer actually read, oldest first, and
         `segmentsTruncated` is the read cap saying it stopped short. `rotated` is
         only the newest rotation's name now, kept so the card can still point at
         it. */
      const [audit, setAudit] = React.useState({
        entries: [], total: 0, matched: 0, clients: [], file: null, error: null, rotated: null,
        segments: [], segmentsTruncated: false, offset: 0, limit: AUDIT_PAGE_DEFAULT,
      })
      const [auditLoaded, setAuditLoaded] = React.useState(false)
      const [auditBusy, setAuditBusy] = React.useState(false)
      const AUDIT_SEARCH_DEBOUNCE = 250
      // The text in the box. It is deliberately separate from
      // `auditQuery.query`, which holds the term the answer was fetched with:
      // the two differ for the length of one debounce, and that difference is
      // what keeps a request per keystroke from ever happening.
      const [auditSearch, setAuditSearch] = React.useState('')
      /* What is typed in the go-to-page box. It is a draft, not the page: the
         box is committed on Enter or on blur, so a half-typed "1" of "12" never
         asks for page one. */
      const [auditJump, setAuditJump] = React.useState('')
      const [env, setEnv] = React.useState(null)
      const [installing, setInstalling] = React.useState(false)
      /* The lines `setup` has printed so far. Kept in state rather than in a
         ref so the log redraws as it grows during an install. */
      const [setupLog, setSetupLog] = React.useState([])
      const [scopes, setScopes] = React.useState(null)
      const [scopesOpen, setScopesOpen] = React.useState(true)
      const [http, setHttp] = React.useState(null)
      const [clients, setClients] = React.useState(null)
      const [tools, setTools] = React.useState(null)
      /* Which groups are folded shut, by group id. Remembered the way the
         datasource groups are, so a reader who only cares about the graph does
         not scroll past four other headings on every visit; the folding itself
         is local to this card and never reaches the Host. */
      const [toolsFolded, setToolsFolded] = React.useState(() =>
        Array.isArray(savedPanel.toolsFolded) ? savedPanel.toolsFolded.map((id) => String(id)) : [],
      )
      const [portDraft, setPortDraft] = React.useState('')
      const [clientBusy, setClientBusy] = React.useState('')
      /* Page A — the relation graph. One datasource at a time, every edge it
         knows, and the four verdicts that move an edge between states. */
      /* The last answer of each page survives the panel being unmounted, but
         only in memory — see keepResult: rows are not written to the browser
         store, only the inputs are. */
      const [graph, setGraphState] = React.useState(() => readResult('graph'))
      const setGraph = (value) => {
        keepResult('graph', value)
        setGraphState(value)
      }
      const [graphBusy, setGraphBusy] = React.useState(false)
      const [graphError, setGraphError] = React.useState(null)
      const [graphSource, setGraphSource] = React.useState(() => String(savedPanel.graphSource || ''))
      /* Which schema the import buttons read. A source pinned to one schema
         answers itself (the host fills it in); a server-level source has to be
         told, and telling it is the whole point of the picker below. */
      const [graphSchema, setGraphSchema] = React.useState(() => String(savedPanel.graphSchema || ''))
      /* The candidates, but only once a button has actually been refused for
         want of one: fetching them up front would list every table of the
         source each time the page opens. */
      const [graphSchemaChoices, setGraphSchemaChoices] = React.useState([])
      const [graphFilter, setGraphFilter] = React.useState(() => String(savedPanel.graphFilter || 'all'))
      const [graphOpen, setGraphOpen] = React.useState('')
      /* A graph of fifty joins is read by looking for one: the needle narrows the
         rows on screen without touching the counts, which stay the graph's own. */
      const [graphQuery, setGraphQuery] = React.useState(() => String(savedPanel.graphQuery || ''))
      const [graphForm, setGraphForm] = React.useState(null)
      const [graphReason, setGraphReason] = React.useState('')
      const [graphCondition, setGraphCondition] = React.useState(null)
      const [graphConditionDraft, setGraphConditionDraft] = React.useState('')
      /* Sharing moves a whole graph + scenes through one JSON bundle. The text
         read from a chosen file and the last preview are transient: a bundle can
         carry somebody's table names, so neither is written to the browser store. */
      const [shareBundle, setShareBundle] = React.useState('')
      const [shareFile, setShareFile] = React.useState('')
      const [sharePreview, setSharePreview] = React.useState(null)
      /* Default is "import by the sender's status (when the catalog allows it)";
         the toggle makes every edge arrive pending. Both are decided here, not
         remembered — the same bundle can be imported into different databases. */
      const [shareRespectStatus, setShareRespectStatus] = React.useState(true)
      const [shareLastImport, setShareLastImport] = React.useState('')
      const [shareBusy, setShareBusy] = React.useState(false)
      const [shareError, setShareError] = React.useState(null)
      const [shareNotice, setShareNotice] = React.useState(null)
      /* What the last "refresh directory" actually read, so the panel can repeat
         it: which tables it got to, which were gone, and which it never reached. */
      const [shareRefresh, setShareRefresh] = React.useState(null)
      /* Blank means "whatever the datasource is configured with"; typing a name
         reads that schema instead, and the cache is kept per schema. Not stored:
         which schema matters depends on the database being shared into. */
      const [shareSchema, setShareSchema] = React.useState('')
      /* Sharing a datasource list is the same two-step dance as a graph bundle
         (choose a file → preview → confirm), with its own file and its own
         preview. Keeping the two previews apart stops a graph preview from
         lighting up the datasource "Confirm" button. Never persisted: a bundle
         names somebody's hosts and accounts. */
      const [dsBundle, setDsBundle] = React.useState(null)
      const [dsFile, setDsFile] = React.useState('')
      const [dsPreview, setDsPreview] = React.useState(null)
      const [dsBusy, setDsBusy] = React.useState(false)
      const [dsError, setDsError] = React.useState(null)
      const [dsNotice, setDsNotice] = React.useState(null)
      /* Which sources the export should carry. Empty means "the whole list",
         which is what the button did before there was anything to pick — a
         reader who just wants everything never has to check a box. Kept apart
         from the list page's `selected`: that one feeds bulk operations on the
         sources, and a share should not inherit a half-made batch. */
      const [dsPicked, setDsPicked] = React.useState([])
      /* What the picker is narrowed to. Kept beside the pick itself because the
         two answer one question — "which sources does this file carry" — and the
         tick-all button has to know which rows are on screen to mean anything. */
      const [dsQuery, setDsQuery] = React.useState('')
      /* The trace form is remembered field by field, not as a whole: the value
         and the datasource are what a reader re-types most often. */
      const [traceValue, setTraceValue] = React.useState(() => String(savedPanel.traceValue || ''))
      const [traceTable, setTraceTable] = React.useState(() => String(savedPanel.traceTable || ''))
      const [traceColumn, setTraceColumn] = React.useState(() => String(savedPanel.traceColumn || ''))
      const [traceDirection, setTraceDirection] = React.useState(() => String(savedPanel.traceDirection || 'both'))
      const [traceSource, setTraceSource] = React.useState(() => String(savedPanel.traceSource || ''))
      const [trace, setTraceState] = React.useState(() => readResult('trace'))
      const setTrace = (value) => {
        keepResult('trace', value)
        setTraceState(value)
      }
      const [traceBusy, setTraceBusy] = React.useState(false)
      const [traceError, setTraceError] = React.useState(null)
      const [traceOpen, setTraceOpen] = React.useState('')
      const [traceScene, setTraceScene] = React.useState(() => String(savedPanel.traceScene || ''))
      /* How a walk is read. The scene dropdown already decides the scope —
         "whole graph" is a free walk, a scene is that scene's tables — so the
         reading is not a second mode: a scene that declares business stages is
         read stage by stage, and the small Stage/Graph switch below only exists
         for those scenes. Without stages there is nothing to switch to, and the
         graph is what is left. */
      const [traceRead, setTraceRead] = React.useState(() => String(savedPanel.traceRead || 'stage'))
      /* keep traceRead in sync with the browser store via remember() at its call sites */
      const [scenes, setScenes] = React.useState([])
      /* The ids the last successful listing returned, or null while there is
         none. A pick remembered from an earlier visit is checked against this
         before it is trusted: the scene it names may have been deleted since. */
      const [sceneIds, setSceneIds] = React.useState(null)
      /* The walk just taken can be saved as a scene. The table list is the one
         the walk actually read, so the scene records what the reader saw instead
         of a second guess at which tables matter. The draft is transient: a name
         is typed, the answer is stored, the form closes. */
      const [traceSceneDraft, setTraceSceneDraft] = React.useState(null)
      /* The manual entry columns stay hidden until asked for: most walks start
         from "wherever the value lives", and two empty boxes over the form read
         as required fields. */
      const [traceManual, setTraceManual] = React.useState(() => savedPanel.traceManual === true)
      /* Nodes arrive open: the rows are how a step is checked, so a reader who
         picked a box should not have to click again to see what it read. The set
         therefore holds the folded ones instead of the open ones. It is kept
         with the walk it belongs to, so reopening the panel returns to the same
         step rather than to the first one. */
      const [traceFolded, setTraceFoldedState] = React.useState(() => {
        const saved = readResult('traceFolded')
        return Array.isArray(saved) ? saved : []
      })
      const setTraceFolded = (value) => {
        keepResult('traceFolded', value)
        setTraceFoldedState(value)
      }
      /* Which node the overview strip is pointing at — set by clicking a box up
         there, cleared when the walk is re-run. */
      const [traceFocus, setTraceFocusState] = React.useState(() => {
        const saved = readResult('traceFocus')
        return typeof saved === 'number' ? saved : 0
      })
      const setTraceFocus = (value) => {
        keepResult('traceFocus', value)
        setTraceFocusState(value)
      }
      /* Which expensive steps the reader has ticked to pay for. One decision for
         many refused hops: tick the smallest table so the cheap end of the list
         is one click away, and leave the rest to the reader rather than
         pre-approving five full scans. A re-opened panel restores the walk from
         memory, so seed it the same way as a fresh run — otherwise the bar says
         one is ticked by default while none is. */
      const smallestConfirmEdge = (result) => {
        const targets = (result && Array.isArray(result.confirmTargets) && result.confirmTargets) || []
        const sized = targets.filter((item) => item && typeof item.rowEstimate === 'number' && item.edge)
        return sized.length ? [sized.slice().sort((a, b) => a.rowEstimate - b.rowEstimate)[0].edge] : []
      }
      const [traceApproved, setTraceApproved] = React.useState(() => smallestConfirmEdge(readResult('trace')))
      /* How much the graph is magnified. A walk that fans out into five lanes does
         not fit any card, and shrinking the text to fit makes the labels unreadable,
         so the picture keeps its own size and the reader scales it. */
      const [traceZoom, setTraceZoomState] = React.useState(() => {
        const saved = readResult('traceZoom')
        return typeof saved === 'number' ? saved : 1
      })
      const setTraceZoom = (value) => {
        keepResult('traceZoom', value)
        setTraceZoomState(value)
      }
      /* The SQL page keeps four things, and they are kept differently on purpose.
         The statement, the ticked ids, the row cap and the consent flag come back
         from the browser store, because they are what a reader re-types and they
         describe no data. The answer does not: it carries rows from every source
         it touched, so it lives in module memory like a walk does and a page
         reload starts blank.

         Nothing is ticked on a first visit. A page whose opening click fans a
         statement out over every registered source is the accident the tool's
         "name your datasources" rule exists to prevent — and the tool refuses
         that unnamed fan-out anyway, so an all-ticked default would only move the
         refusal from the checkbox list to the server. */
      const [sqlStatement, setSqlStatement] = React.useState(() => String(savedPanel.sqlStatement || ''))
      const [sqlTicked, setSqlTicked] = React.useState(() => {
        const saved = savedPanel.sqlTicked
        return Array.isArray(saved) ? saved.filter((id) => typeof id === 'string' && id) : []
      })
      /* Kept as the text that was typed, never as the clamped number: a
         controlled `value={sqlRowCap(text)}` would rewrite the box on every
         keystroke, so clearing it to type a new number would snap back to 2000
         and the reader could never type `8`. The clamp runs once per send. */
      const [sqlRows, setSqlRows] = React.useState(() => String(savedPanel.sqlRows || '2000'))
      const [sqlConsentOn, setSqlConsentOn] = React.useState(() => savedPanel.sqlConsentOn === true)
      const [sqlResult, setSqlResultState] = React.useState(() => readResult('sql'))
      /* Which column orders the merged table, and the one needle that narrows
         it. Not persisted: they describe a reading of one answer, not a
         preference, and the answer itself starts blank on a reload. */
      const [sqlSort, setSqlSort] = React.useState({ key: '', descending: false })
      const [sqlFilter, setSqlFilter] = React.useState('')
      /* Which sources the picker shows. Not a remembered preference: a filter
         left behind after a reload is a list that claims the registry is
         smaller than it is, and the tick buttons would act on that claim. */
      const [sqlSourceQuery, setSqlSourceQuery] = React.useState('')
      /* Which source cards are folded shut. Like the sort, this describes the
         answer on screen; the next run replaces the cards, so it starts empty. */
      const [sqlFoldedCards, setSqlFoldedCards] = React.useState([])
      /* Where the caret is, so the completion can be computed from the same
         render that draws the text. Not persisted: it describes one cursor. */
      const [sqlCaret, setSqlCaret] = React.useState(0)
      /* The box itself, so an accepted completion can put the caret after the
         text it inserted. Held here rather than in `SqlPanel` because that
         component is presentational and owns no refs; it receives this one as a
         prop. */
      const sqlBoxRef = React.useRef(null)
      /* An offset waiting for the render that carries it. A number while an
         accept is in flight, `null` the rest of the time — so ordinary typing,
         which also changes the text, never has a caret to apply. */
      const sqlPendingCaret = React.useRef(null)
      /* Table names, per ticked source, read from the host's cache. Fetched on
         entering the page and whenever the ticks change — never on a keystroke. */
      const [sqlCatalog, setSqlCatalog] = React.useState({ sources: {} })
      /* A retry pressed on a source that has nothing cached does not change the
         missing list — it was missing before and it is missing after — so the
         pressed count is the change the effect keys on. */
      const [sqlCatalogRetry, setSqlCatalogRetry] = React.useState(0)
      /* Columns, per (source, table). A session cache: the point of it is that a
         table is described once, however many times its name is typed. */
      const [sqlColumns, setSqlColumns] = React.useState({})
      const [sqlSuggestIndex, setSqlSuggestIndex] = React.useState(0)
      /* Closed by Escape, and by nothing else: the next edit or caret move
         reopens it, because the reader is typing again. */
      const [sqlSuggestDismissed, setSqlSuggestDismissed] = React.useState(false)
      const [sqlSuggestForced, setSqlSuggestForced] = React.useState(false)
      const setSqlResult = (value) => {
        keepResult('sql', value)
        setSqlResultState(value)
        /* A sort key and a filter belong to the columns that were on screen
           when they were chosen; the next run brings different rows and
           possibly different columns, and a filter left behind would hide rows
           the reader never meant to hide. */
        setSqlSort({ key: '', descending: false })
        setSqlFilter('')
        setSqlFoldedCards([])
        /* The run is over, so the list folds out of the way — an answer, a page
           of failures, or a transport error all end the same way, and the next
           edit or caret move brings the list back. */
        setSqlSuggestDismissed(true)
      }
      const [sqlBusy, setSqlBusy] = React.useState(false)
      const [sqlError, setSqlError] = React.useState(null)
      /* The Scenes page edits one scene at a time: `sceneEdit` is the draft on the
         right, `scenePicked` the id of the row on the left. The draft is separate
         from the list so typing a name does not rename the list entry until the
         save button says so — a scene that is renamed by accident is not obvious
         afterwards, because there is no undo. */
      const [sceneSource, setSceneSource] = React.useState(() => String(savedPanel.sceneSource || ''))
      const [sceneRows, setSceneRows] = React.useState([])
      const [scenePicked, setScenePicked] = React.useState('')
      /* A draft that is not a stored scene yet. It cannot be `scenePicked`:
         that state is a row id, and a new scene has none until it is saved. */
      const [sceneNew, setSceneNew] = React.useState(false)
      const [sceneEdit, setSceneEdit] = React.useState(null)
      const [sceneDirty, setSceneDirty] = React.useState(false)
      const [sceneBusy, setSceneBusy] = React.useState(false)
      const [sceneError, setSceneError] = React.useState(null)
      /* A notice is a consequence to report, not a validation error: removing a
         member also dropped the stages and keys that named it. */
      const [sceneNotice, setSceneNotice] = React.useState(null)
      const [sceneQuery, setSceneQuery] = React.useState('')
      const [sceneCatalog, setSceneCatalog] = React.useState(null)
      const [sceneCatalogError, setSceneCatalogError] = React.useState(null)
      const [sceneAddOpen, setSceneAddOpen] = React.useState(false)
      const [sceneDeleteAsk, setSceneDeleteAsk] = React.useState(false)
      /* The edge list of the edited datasource, for the one thing the scene row
         cannot answer: an "isolated" member may still be joined to tables that are
         not in the scene. The scene shows that difference and offers to take the
         other end in; the edges themselves stay where they live. */
      const [sceneGraph, setSceneGraph] = React.useState(null)
      /* Which member has its join candidates open, and the columns those
         candidates are read from. One `describe_table` per member table, cached by
         name: the catalogue is the only thing consulted, never a row. */
      const [sceneLinkFor, setSceneLinkFor] = React.useState('')
      const [sceneColumns, setSceneColumns] = React.useState({})
      /* Business keys are declared on the draft and tried against the live
         catalogue before saving: `preview_aliases` answers "does this value
         actually live in these columns", which saving alone cannot know. The
         zero-hit acknowledgement is why Save can be blocked without the store
         understanding anything about types. */
      const [scenePreview, setScenePreview] = React.useState(null)
      const [scenePreviewValue, setScenePreviewValue] = React.useState('')
      const [scenePreviewBusy, setScenePreviewBusy] = React.useState(false)
      const [scenePreviewError, setScenePreviewError] = React.useState(null)
      const [sceneZeroAck, setSceneZeroAck] = React.useState(false)

      /* Every /audit answer — first load, a page step, a filter change, refresh —
         goes through one mapper so a read error and the rotated-file hint survive
         all of them. A page replaces the page before it: the pager moves a window
         over the file rather than growing a list nobody can leave. */
      const applyAuditPayload = React.useCallback((payload) => {
        setAudit(() => {
          const page = payload.entries || []
          return {
            entries: page,
            total: payload.total || 0,
            matched: payload.matched || 0,
            clients: payload.clients || [],
            file: payload.file || null,
            error: payload.error || null,
            rotated: payload.rotated || null,
            segments: payload.segments || [],
            segmentsTruncated: payload.segmentsTruncated === true,
            offset: payload.offset === undefined ? 0 : Math.max(0, Math.floor(Number(payload.offset) || 0)),
            /* Clamped the same way the request clamps it, so the pager's maths
               can never run on a size the Host would refuse to serve. */
            limit: Math.max(1, Math.min(200, Math.floor(Number(payload.limit) || AUDIT_PAGE_DEFAULT))),
          }
        })
        setAuditLoaded(true)
      }, [])

      const load = React.useCallback(async () => {
        setBusy(true)
        try {
          const data = await apiGet('/health')
          setState({ status: 'ready', data, error: null })
          if (data.settings) setSettings(data.settings)
          /* Two of these routes only exist where DSH does. Asking anyway would
             be answered with 404 `dsh_only` on every page load, which turns the
             console into a list of things that are working as intended. */
          const withoutDsh = data.standalone === true
          /* The audit log is read only when its tab is opened, not on every
             panel load: a full-file read and parse on a screen nobody visited
             is wasted work. */
          void apiGet('/python/env')
            .then((payload) => setEnv(payload))
            .catch(() => {})
          if (!withoutDsh) {
            void apiGet('/scopes')
              .then((payload) => setScopes({ sessions: payload.sessions || [], archived: payload.archived || [] }))
              .catch(() => {})
            void apiGet('/http/status')
              .then((payload) => setHttp(payload))
              .catch(() => {})
          }
          void apiGet('/clients')
            .then((payload) => setClients(payload))
            .catch(() => {})
          void apiGet('/tools')
            .then((payload) => setTools(payload))
            .catch(() => {})
        } catch (error) {
          setState({ status: 'error', data: null, error: String((error && error.message) || error) })
        } finally {
          setBusy(false)
        }
      }, [])

      React.useEffect(() => {
        load()
      }, [load])

      /* One writer for the tab: a screen that is reopened lands where it was
         left. Sub-views keep their tab (the structure browser is a list screen,
         the import runs under its own tab), so this is the tab bar's state. */
      React.useEffect(() => {
        writePanel({ tab })
      }, [tab])

      /* Only the audit tab pays for the audit file. The first visit reads the
         newest page; a later refresh is an explicit button, and load more asks
         for the next slice by offset. */
      const auditSeq = React.useRef(0)
      const auditQueryRef = React.useRef({ query: '', outcome: '', client: '', limit: AUDIT_PAGE_DEFAULT })

      const loadAudit = React.useCallback(async (patch = {}) => {
        /* No "already busy, drop it" guard here. A dropped search request can
           never be re-issued by anything else — the box would sit showing a
           term that was never searched — so the newest request always runs and
           the ticket below decides which answer survives. */
        const next = { ...auditQueryRef.current, ...patch }
        const offset = typeof next.offset === 'number' ? Math.max(0, Math.floor(next.offset)) : 0
        const limit = Math.max(1, Math.min(200, Math.floor(Number(next.limit) || AUDIT_PAGE_DEFAULT)))
        /* The size is remembered before the request leaves, not after its
           answer: a second request issued while this one is out has to carry
           the size the reader just chose, not the one whose answer is still in
           flight — otherwise picking 50 and then clicking a filter silently
           reverts to 12. The filters themselves keep their answered values,
           because each of their call sites is already optimistic on its own. */
        auditQueryRef.current = { ...auditQueryRef.current, limit }
        setAuditQuery((current) => (current.limit === limit ? current : { ...current, limit }))
        const ticket = auditSeq.current + 1
        auditSeq.current = ticket
        setAuditBusy(true)
        try {
          const payload = await apiGet(`/audit?${auditParams(next, offset, limit)}`)
          // An answer that is no longer the latest is dropped: a keystroke
          // already asked for a newer one, and merging would show both.
          if (ticket !== auditSeq.current) return
          auditQueryRef.current = { query: next.query, outcome: next.outcome, client: next.client, limit }
          setAuditQuery(auditQueryRef.current)
          applyAuditPayload(payload)
        } catch (error) {
          if (ticket !== auditSeq.current) return
          /* A transport failure is still a failure: show it instead of an
             empty list that claims there are no calls to audit. */
          setAudit((current) => ({ ...current, error: String((error && error.message) || error) }))
          setAuditLoaded(true)
        } finally {
          /* Only the newest request owns the spinner; an older answer that
             arrives late must not clear it while the newer one is still out. */
          if (ticket === auditSeq.current) setAuditBusy(false)
        }
      }, [applyAuditPayload])

      React.useEffect(() => {
        if (tab === 'audit' && !auditLoaded) void loadAudit({ offset: 0 })
      }, [tab, auditLoaded, loadAudit])

      /* A keystroke is not a request. The box settles for a moment and only
         then asks, so typing "dbmcp" costs one round trip instead of six. */
      React.useEffect(() => {
        const handle = setTimeout(() => {
          if (!auditLoaded) return
          const settled = auditSearch.trim()
          if (settled === auditQuery.query) return
          void loadAudit({ query: settled, offset: 0 })
        }, AUDIT_SEARCH_DEBOUNCE)
        return () => clearTimeout(handle)
      }, [auditSearch, auditQuery.query, auditLoaded, loadAudit])

      /* One page is `audit.limit` rows, and the Host reports back the size it
         actually used — so the counter and the offsets are computed from the
         answer rather than from a constant that a size change would silently
         contradict. */
      const auditPerPage = Math.max(1, Math.min(200, Math.floor(Number(audit.limit) || AUDIT_PAGE_DEFAULT)))
      const auditPages = Math.max(1, Math.ceil(audit.matched / auditPerPage))
      const auditPage = Math.min(auditPages, Math.floor(audit.offset / auditPerPage) + 1)
      const auditHasPrev = auditPage > 1
      const auditHasNext = auditPage < auditPages

      /* Every way of moving — a number, an arrow, an ellipsis — lands here, so
         the clamp lives in one place: a page past either end is the end itself,
         and a page that is not a number is page one. */
      const auditGo = React.useCallback((page) => {
        const target = Math.max(1, Math.min(auditPages, Math.floor(Number(page) || 1)))
        void loadAudit({ offset: (target - 1) * auditPerPage })
      }, [auditPages, auditPerPage, loadAudit])

      const auditPrev = React.useCallback(() => auditGo(auditPage - 1), [auditGo, auditPage])

      const auditNext = React.useCallback(() => auditGo(auditPage + 1), [auditGo, auditPage])

      /* An ellipsis moves five pages, which is the step every pager that draws
         one uses: far enough to be worth a click, near enough to stay readable. */
      const auditJumpGap = React.useCallback((direction) => {
        auditGo(auditPage + (Number(direction) || 1) * 5)
      }, [auditGo, auditPage])

      /* The go-to-page box is a draft: it is committed on Enter or on blur, so
         a typed "1" on the way to "12" never asks for page one. An empty box
         and the page already on screen both leave the log where it is. */
      const commitAuditJump = React.useCallback(() => {
        const raw = auditJump.trim()
        if (!raw) return
        const target = Math.max(1, Math.min(auditPages, Math.floor(Number(raw) || 1)))
        setAuditJump('')
        if (target !== auditPage) auditGo(target)
      }, [auditJump, auditPages, auditPage, auditGo])

      /* Re-read the page on screen. Rotated segments are deleted by the retention
         setting between two reads, which shortens the log: snapping to the last
         page that still exists beats landing on an empty one. */
      const refreshAudit = React.useCallback(() => {
        const lastStart = Math.max(0, (auditPages - 1) * auditPerPage)
        void loadAudit({ offset: Math.min(audit.offset, lastStart) })
      }, [auditPages, auditPerPage, audit.offset, loadAudit])

      const data = state.data
      const apiOk = state.status === 'ready' && data && data.ok === true
      /* `dsh-db-mcp ui` serves this same panel with no DSH behind it. The host
         says so in /health, which keeps the decision in one place: the controls
         that only mean something to a DSH agent are not drawn here, and the
         routes behind them are refused too (so hiding is a courtesy, not the
         guard). Nothing below changes when data.standalone is false. */
      const standalone = Boolean(data && data.standalone === true)
      const sources = (data && data.datasources) || []
      // What the Python side recorded about catalog cache writes: a failed write
      // never fails the metadata read, so this is the only place it shows up.
      const catalogHealth = (data && data.catalog) || null
      // Connection attempts the MCP server stopped waiting for. A driver stuck
      // in a read cannot be interrupted, so the attempt outlives the answer; the
      // server counts them, and this is where the count becomes visible.
      const connectHealth = (data && data.connects) || null
      /* The host checks every stored source as /health is built, so the page can
         say what is wrong before a single Test button is pressed. */
      const problems = (data && data.problems) || null
      /* Filters ride on the request, so they cover the whole file and not only
         the page that happens to be in memory. */
      /* Literal labels keep the dictionary keys visible to the i18n checks —
         a `t(`audit.filter.${id}`)` would hide them as a computed key. */
      const auditFilters = [
        { id: '', label: t('audit.filter.all') },
        { id: 'failed', label: t('audit.filter.failed') },
        { id: 'ok', label: t('audit.filter.ok') },
      ]
      /* The Host returns every caller the filters admit, so picking one no
         longer hides the others. A stale selection — a search that dropped a
         caller — falls back to "all" instead of an empty list. */
      const auditClients = audit.clients
      const clientFilterValue = auditQuery.client && auditClients.includes(auditQuery.client) ? auditQuery.client : ''

      /* A selection the menu no longer offers has to leave the request as well
         as the label: showing "all" while still asking for the caller nobody
         offers draws an honest 0 of 0 under a menu that promises everything.
         The call runs once per caller, and only while the tab is live. */
      React.useEffect(() => {
        const chosen = auditQuery.client
        if (!chosen || !Array.isArray(audit.clients) || audit.clients.includes(chosen)) return
        if (tab !== 'audit' || !auditLoaded) return
        setAuditQuery((current) => ({ ...current, client: '' }))
        void loadAudit({ client: '', offset: 0 })
      }, [audit.clients, auditQuery.client, auditLoaded, loadAudit, tab])

      /** Open the source a problem refers to, so the fix is one click away. */
      const openSource = (id) => {
        const source = sources.find((item) => item && item.id === id)
        if (source) setView({ mode: 'edit', source })
      }

      const finish = (message, isError) => {
        setNotice({ message, isError: Boolean(isError) })
        setView({ mode: 'list' })
        load()
      }

      /* `secret` carries what happened to the stored password. A target change
         clears it, and the notice says so — otherwise the next Test fails with
         an authentication error that looks like a wrong password. `permissions`
         carries the other half of the same rule: write access and DDL are
         withdrawn with it, and a source that came back read-only without a word
         looks like a bug in the save. */
      const save = (source, secret, permissions) => {
        const name = source.name || source.id
        const lostPassword = Boolean(secret && secret.needsPassword === true)
        const lostPermissions = Boolean(permissions && permissions.reset === true)
        if (lostPassword && lostPermissions) {
          finish(fmt(t('notice.savedResetTarget'), { name }), false)
          return
        }
        if (lostPermissions) {
          finish(fmt(t('notice.savedPermissionsWithdrawn'), { name }), false)
          return
        }
        if (lostPassword) {
          finish(fmt(t('notice.savedNeedsPassword'), { name }), false)
          return
        }
        finish(fmt(t('notice.saved'), { name }), false)
      }

      const remove = async (source) => {
        if (pendingDelete !== source.id) {
          setPendingDelete(source.id)
          return
        }
        setPendingDelete(null)
        try {
          await apiPost('/datasources/delete', { id: source.id })
          /* The folder of open groups belonged to a source nobody can open now.
             Left behind it would outlive the id and reopen a group of the next
             source that happened to be given that id. */
          forgetSchemaOpen(source.id)
          finish(fmt(t('notice.deleted'), { name: source.name || source.id }), false)
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      const toggleSelected = (id) => {
        setPendingBulkDelete(false)
        setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
      }

      const runBulk = async (action, extra = {}) => {
        if (selected.length === 0) return
        setBusy(true)
        try {
          const payload = await apiPost('/datasources/bulk', { action, ids: selected, ...extra })
          const affected = Number(payload && payload.affected) || selected.length
          /* Deleting a batch takes its fold state with it, for the same reason a
             single delete does. */
          if (action === 'delete') for (const id of selected) forgetSchemaOpen(id)
          setSelected([])
          setPendingBulkDelete(false)
          setBulkGroup('')
          if (action === 'group') {
            const name = String(extra.group || '').trim() || t('group.unassigned')
            finish(t('notice.bulkGrouped').replace('{n}', String(affected)).replace('{group}', name), false)
          } else {
            finish(t('notice.bulkDone').replace('{n}', String(affected)), false)
          }
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        } finally {
          setBusy(false)
        }
      }

      /**
       * Flip one source between read-only and writable from its row switch.
       *
       * Writable now means "may write to every schema it can see": there is no
       * whitelist to ask about, so the switch is a pure flag flip.
       */
      const toggleReadOnly = (source) => askReadOnly(source)

      /** POST the flag; `allowDdl` rides along when a DDL switch flips. */
      const setReadOnly = async (source, readOnly, allowDdl) => {
        const name = source.name || source.id
        setBusy(true)
        try {
          const body = { action: 'readOnly', ids: [source.id], readOnly }
          if (allowDdl !== undefined) body.allowDdl = allowDdl === true
          await apiPost('/datasources/bulk', body)
          const globalOpen = Boolean(settings && settings.allowWrite)
          const message = readOnly
            ? t('notice.nowReadOnly').replace('{name}', name)
            : globalOpen
              ? t('notice.nowWritable').replace('{name}', name)
              : t('notice.nowWritableLocked').replace('{name}', name)
          setNotice({ message, isError: false })
          load()
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
          throw error
        } finally {
          setBusy(false)
        }
      }

      /**
       * Narrowing is always allowed; widening asks first.
       *
       * Setting read-only back on, or turning DDL off, only removes a power, so
       * those go straight through in both modes. Clearing read-only and turning
       * DDL on hand a live database to the model, so standalone they wait for the
       * word — the same word the command line asks for, and the same one the
       * request itself has to carry.
       */
      const askReadOnly = (source) => {
        const next = nextReadOnly(source)
        const name = source.name || source.id
        if (next) {
          void setReadOnly(source, true)
          return
        }
        askDanger({
          kind: 'read-only',
          word: source.id,
          title: fmt(t('danger.writableTitle'), { name }),
          lines: [fmt(t('danger.writableBody'), { name }), t('danger.notABoundary')],
          run: () => setReadOnly(source, false),
        })
      }

      /** Flip the DDL switch, which rides alongside the writable flag. */
      const askDdl = (source) => {
        const next = source.allowDdl !== true
        const name = source.name || source.id
        if (!next) {
          void setReadOnly(source, false, false)
          return
        }
        askDanger({
          kind: 'allow-ddl',
          word: source.id,
          title: fmt(t('danger.ddlTitle'), { name }),
          lines: [fmt(t('danger.ddlBody'), { name }), t('danger.notABoundary')],
          run: () => setReadOnly(source, false, true),
        })
      }

      const bulkDelete = async () => {
        if (selected.length === 0) return
        if (!pendingBulkDelete) {
          setPendingBulkDelete(true)
          return
        }
        await runBulk('delete')
      }

      /**
       * The bulk button that hands several databases over at once.
       *
       * Narrowing the selection to read-only is one click; clearing read-only on
       * a whole selection is the same widening the row switch asks about, only
       * bigger, so it is asked the same way. Standalone only — `askDanger` runs
       * the request straight through inside DSH, where the click stays a click.
       */
      const bulkWritable = () => {
        if (selected.length === 0) return
        const count = selected.length
        askDanger({
          kind: 'bulk-read-only',
          word: 'writable',
          title: fmt(t('danger.bulkTitle'), { n: count }),
          lines: [fmt(t('danger.bulkBody'), { n: count }), t('danger.notABoundary')],
          run: () => runBulk('readOnly', { readOnly: false }),
        })
      }

      const probe = async (source) => {        setProbing(source.id)
        try {
          const result = await apiPost('/datasources/test', { id: source.id })
          const probeInfo = result.probe || {}
          if (probeInfo.ok) {
            setNotice({ message: fmt(t('notice.probeOk'), { name: source.name, ms: probeInfo.latencyMs }), isError: false })
          } else {
            /* the failing row already carries the message; a banner on top would just repeat it */
            setNotice(null)
          }
          load()
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        } finally {
          setProbing(null)
        }
      }

      const restartMcp = async () => {
        setBusy(true)
        try {
          const result = await apiPost('/mcp/restart', {})
          setNotice({
            message: result.ok
              ? t('notice.mcpReady').replace('{count}', String((result.tools || []).length))
              : `${t('diag.mcpFailed')} ${result.error || ''}`,
            isError: !result.ok,
          })
          await load()
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        } finally {
          setBusy(false)
        }
      }

      const copyProbe = async (source) => {
        try {
          await copyText(probeReport(source, data.plugin))
          setCopiedId(source.id)
          setTimeout(() => setCopiedId((prev) => (prev === source.id ? null : prev)), 1600)
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /** The chip copies the bare id: that is the token the user pastes in chat. */
      const copyId = async (id) => {
        try {
          await copyText(id)
          setCopiedChip(id)
          setTimeout(() => setCopiedChip((prev) => (prev === id ? null : prev)), 1600)
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /** Copy the MCP endpoint, ready to paste into another agent's settings. */
      const copyEndpoint = async (url) => {
        if (!url) return
        try {
          await copyText(url)
          setCopiedEndpoint(true)
          setTimeout(() => setCopiedEndpoint(false), 1600)
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /* One place for the widenings: the word to type, the lines that say what it
         will do, and the action to run once the word matches. Standalone only —
         inside DSH these stay one click, because that panel is already behind a
         window the user opened deliberately. `powerDoor` refuses an unlisted
         kind, so the list and the guards cannot drift apart. */
      const askDanger = (request) => {
        powerDoor(request.kind)
        if (!standalone) {
          request.run()
          return
        }
        setPendingDanger(request)
      }

      const toggleWrite = async (next) => {
        if (next) {
          askDanger({
            kind: 'write',
            word: 'allow-write',
            title: t('danger.writeTitle'),
            lines: [t('danger.writeBody'), t('danger.notABoundary')],
            run: () => toggleWriteNow(next),
          })
          return
        }
        await toggleWriteNow(next)
      }

      const toggleWriteNow = async (next) => {
        try {
          const payload = await apiPost('/settings', { allowWrite: next })
          setSettings(payload.settings || { allowWrite: next })
          setNotice({ message: next ? t('notice.writeOn') : t('notice.writeOff'), isError: false })
          load()
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /** Drop the limits the agent put on one conversation. */
      const removeScope = async (session) => {
        try {
          const payload = await apiPost('/scopes/delete', { session })
          setScopes({ sessions: payload.sessions || [], archived: payload.archived || [] })
          setNotice({ message: t('scopes.removed'), isError: false })
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /** Drop every conversation limit at once. */
      const clearScopes = async () => {
        try {
          await apiPost('/scopes/clear', {})
          setScopes({ sessions: [], archived: [] })
          setNotice({ message: t('scopes.cleared'), isError: false })
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /** Open the docs folder in the desktop file manager. */
      const revealFolder = async (which) => {
        try {
          const payload = await apiPost('/reveal', { which })
          setNotice(payload && payload.ok ? { message: payload.dir, isError: false } : null)
        } catch (error) {
          setNotice({ message: `${t('notice.revealFail')} ${String((error && error.message) || error)}`, isError: true })
        }
      }

      const installDeps = async () => {
        setInstalling(true)
        setNotice(null)
        setSetupLog([])
        /* Poll while the install runs: the POST only answers when it is over,
           and a page that says nothing for a minute reads as broken. The timer
           stops on the first poll that finds it finished, so a failure leaves
           the last lines on screen for the reader to read. */
        const poll = setInterval(async () => {
          try {
            const status = await apiGet('/python/env')
            if (status && Array.isArray(status.lines)) setSetupLog(status.lines)
          } catch {
            /* A poll that fails is not worth a banner; the install is still
               the thing being reported. */
          }
        }, 1200)
        try {
          const payload = await apiPost('/python/setup', {})
          if (payload && payload.python) setEnv(payload.python)
          if (payload && Array.isArray(payload.lines)) setSetupLog(payload.lines)
          const failed = (payload && payload.steps ? payload.steps : []).find((step) => !step.ok)
          setNotice({
            message:
              payload && payload.ok
                ? t('notice.depsOk')
                : `${t('notice.depsFail')}${failed && failed.reason ? ` ${failed.reason}` : ''}`,
            isError: !(payload && payload.ok),
          })
          load()
        } catch (error) {
          setNotice({ message: `${t('notice.depsFail')} ${String((error && error.message) || error)}`, isError: true })
        } finally {
          clearInterval(poll)
          setInstalling(false)
        }
      }

      /** Start or stop the HTTP endpoint other agents connect to. */
      const controlHttp = async (action) => {
        setBusy(true)
        try {
          const port = Number(portDraft || (http && http.port) || (settings && settings.httpPort) || 8765)
          const payload = await apiPost(`/http/${action}`, action === 'start' ? { port } : {})
          if (payload && payload.http) setHttp(payload.http)
          setNotice({
            message: payload && payload.http && payload.http.running ? t('notice.httpOn') : t('notice.httpOff'),
            isError: !(payload && payload.ok !== false),
          })
          await load()
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        } finally {
          setBusy(false)
        }
      }

      /**
       * Write this server into one client's own configuration file.
       *
       * Standalone the entry goes through the installed launcher, exactly like
       * `dsh-db-mcp client-config` writes it: the client must keep starting the
       * package that is actually installed after an upgrade, and an absolute
       * path into an npx cache would not.
       */
      const configureClient = async (client, transport) => {
        const busyKey = `${client.id}:${transport}`
        setClientBusy(busyKey)
        setNotice(null)
        try {
          const payload = await apiPost('/clients/configure', {
            client: client.id,
            transport,
            ...(standalone ? { launcher: true } : {}),
          })
          setNotice({
            message: fmt(t('notice.clientReady'), { name: client.label, transport: payload.transport || transport }),
            isError: false,
          })
          await load()
        } catch (error) {
          const body = (error && error.payload) || {}
          const hint = body.hint ? ` ${body.hint}` : ''
          setNotice({ message: `${String((error && error.message) || error)}${hint}`, isError: true })
        } finally {
          setClientBusy('')
        }
      }

      /** Publish or withdraw one tool for the agent. */
      const [limitDraft, setLimitDraft] = React.useState({})

      /* The four numbers that decide what a step may cost. They live in
         settings.json like the row limits do, so the panel edits them and the
         Python side re-reads the file on the next trace. */
      const [costDraft, setCostDraft] = React.useState({})

      /* Same defaults and caps as `COST_DEFAULTS` / `COST_CAPS` in
         server/relations.py and src/host.js: the three layers have to agree or an
         input the panel accepts would be silently changed underneath. */
      const COST_RULES = [
        { key: 'slowMs', min: 10, max: 60000, fallback: 200 },
        { key: 'timingWindow', min: 1, max: 20, fallback: 5 },
        { key: 'trustSamples', min: 1, max: 20, fallback: 3 },
        { key: 'bigTableRows', min: 1000, max: 1000000000, fallback: 1000000 },
      ]

      /* Named one by one rather than built from the key string: the i18n check
         reads the source for literal translate calls, so a template literal here
         would hide the lookup and leave the keys unreachable. */
      const costName = (rule) =>
        rule.key === 'slowMs'
          ? t('cost.slowMs')
          : rule.key === 'timingWindow'
            ? t('cost.timingWindow')
            : rule.key === 'trustSamples'
              ? t('cost.trustSamples')
              : t('cost.bigTableRows')

      const costUnit = (rule) =>
        rule.key === 'slowMs'
          ? t('cost.slowMsUnit')
          : rule.key === 'timingWindow'
            ? t('cost.timingWindowUnit')
            : rule.key === 'trustSamples'
              ? t('cost.trustSamplesUnit')
              : t('cost.bigTableRowsUnit')

      const costHint = (rule) =>
        rule.key === 'slowMs'
          ? t('cost.slowMsHint')
          : rule.key === 'timingWindow'
            ? t('cost.timingWindowHint')
            : rule.key === 'trustSamples'
              ? t('cost.trustSamplesHint')
              : t('cost.bigTableRowsHint')

      const costValues = React.useMemo(() => {
        const stored = (tools && tools.cost) || {}
        const values = {}
        for (const rule of COST_RULES) {
          const raw = Number(stored[rule.key])
          values[rule.key] = Number.isInteger(raw) ? raw : rule.fallback
        }
        return values
      }, [tools])

      /* The two limits a catalog refresh obeys: one table, and the whole run.
         They live in settings.json next to the cost thresholds, so the panel
         edits them and the next refresh reads the new numbers. */
      const [catalogDraft, setCatalogDraft] = React.useState({})

      /* The catalog refresh limits: the bounds and defaults come from the host
         (`tools.catalogRules`, read out of server/catalog-limits.json), so this page
         never states a number of its own — an input accepted here is exactly the
         input the server will keep. The literal below only decides how to render a
         rule whose name the panel does not know yet. */
      const catalogRulesFrom = (tools) => {
        const listed = tools && Array.isArray(tools.catalogRules) ? tools.catalogRules : []
        const rules = []
        for (const item of listed) {
          if (!item || typeof item.key !== 'string') continue
          const min = Number(item.min)
          const max = Number(item.max)
          const fallback = Number(item.fallback)
          if (!Number.isInteger(min) || !Number.isInteger(max) || !Number.isInteger(fallback)) continue
          rules.push({ key: item.key, min, max, fallback })
        }
        return rules
      }

      const CATALOG_RULES = catalogRulesFrom(tools)

      // Literal t() calls keep the i18n dead-key check honest — a rule whose name
      // the panel does not know falls back to the host's key rather than going blank.
      const CATALOG_LABELS = {
        perTableMs: [t('catalog.perTableMs'), t('catalog.perTableMsUnit'), t('catalog.perTableMsHint')],
        totalMs: [t('catalog.totalMs'), t('catalog.totalMsUnit'), t('catalog.totalMsHint')],
        connectTimeoutMs: [t('catalog.connectTimeoutMs'), t('catalog.connectTimeoutMsUnit'), t('catalog.connectTimeoutMsHint')],
        watchdogMarginMs: [t('catalog.watchdogMarginMs'), t('catalog.watchdogMarginMsUnit'), t('catalog.watchdogMarginMsHint')],
        connectCooldownMs: [t('catalog.connectCooldownMs'), t('catalog.connectCooldownMsUnit'), t('catalog.connectCooldownMsHint')],
      }

      const catalogName = (rule) => (CATALOG_LABELS[rule.key] || [rule.key])[0]

      const catalogUnit = (rule) => (CATALOG_LABELS[rule.key] || [null, 'ms'])[1]

      const catalogHint = (rule) => (CATALOG_LABELS[rule.key] || [null, null, ''])[2]

      const catalogValues = React.useMemo(() => {
        const stored = (tools && tools.catalog) || {}
        const values = {}
        for (const rule of CATALOG_RULES) {
          const raw = Number(stored[rule.key])
          values[rule.key] = Number.isInteger(raw) ? raw : rule.fallback
        }
        return values
      }, [tools])
      /* ------------------------------------------------------- relation graph
         Page A reads one datasource's graph and nothing else. The panel has
         exactly one page that takes a written statement, and this is not it:
         every action here is one of the six graph tools, so a page that only
         ever moves edges cannot become a query console. The SQL page's box is
         the single exception, and it is worth stating why it can be: the shape
         of the request is fixed there too — sources are ticked, the statement
         is the only free text, and the merge is done by the server. Every other
         page still builds its statements server-side. */

      /** The datasource the graph page is showing: the pick, else the first one. */
      const graphTarget = React.useMemo(() => {
        if (graphSource && sources.some((item) => item.id === graphSource)) return graphSource
        return sources[0] ? sources[0].id : ''
      }, [graphSource, sources])

      const loadGraph = React.useCallback(async () => {
        if (!graphTarget) {
          setGraph({ edges: [], counts: null, total: 0, truncated: false })
          setGraphError(null)
          return
        }
        setGraphBusy(true)
        try {
          const payload = await apiGet(`/relations?datasource=${encodeURIComponent(graphTarget)}`)
          if (payload.ok === false) {
            const failure = payload.error || {}
            setGraphError(failureText(t, failure, 'list_edges failed'))
            setGraph({ edges: [], counts: null, total: 0, truncated: false })
            return
          }
          setGraphError(null)
          setGraph({
            edges: payload.edges || [],
            counts: payload.counts || null,
            total: payload.total || 0,
            truncated: payload.truncated === true,
          })
        } catch (error) {
          const body = (error && error.payload) || {}
          setGraphError(failureText(t, body, (error && error.message) || ''))
          setGraph({ edges: [], counts: null, total: 0, truncated: false })
        } finally {
          setGraphBusy(false)
        }
      }, [graphTarget])

      React.useEffect(() => {
        if (tab !== 'graph') return
        void loadGraph()
      }, [tab, loadGraph])

      /** Run one graph write and fold its outcome back into the notice line. */
      const graphAction = async (path, body, message) => {
        setGraphBusy(true)
        setNotice(null)
        try {
          const payload = await apiPost(path, { ...body, datasource: graphTarget, schema: graphSchema || undefined })
          if (payload && payload.ok === false) {
            const failure = payload.error || {}
            /* The host answers a source with tables in several schemas with the
               list it found, because a button cannot ask a follow-up question
               and a refusal reading "pick a schema" with nothing to pick from
               is the same dead end in a nicer sentence. */
            if (failure.code === 'needs_schema' && Array.isArray(payload.schemas)) {
              setGraphSchemaChoices(payload.schemas.map((name) => String(name)))
            }
            setNotice({ message: failureText(t, failure, payload.message || 'the tool reported an error'), isError: true })
            return null
          }
          if (message) setNotice({ message, isError: false })
          await loadGraph()
          return payload
        } catch (error) {
          const body2 = (error && error.payload) || {}
          const failure = body2.error || {}
          if (failure.code === 'needs_schema' && Array.isArray(body2.schemas)) {
            setGraphSchemaChoices(body2.schemas.map((name) => String(name)))
          }
          setNotice({ message: failureText(t, failure, body2.message || (error && error.message) || ''), isError: true })
          return null
        } finally {
          setGraphBusy(false)
        }
      }

      const discoverEdges = () => graphAction('/relations/discover', {}, t('notice.discovered'))

      /* The answer carries how much was actually mined. Saying "connections were
         mined" when nothing new came out of the log reads as if the graph grew. */
      const mineEdges = async () => {
        const payload = await graphAction('/relations/mine', {})
        if (!payload) return
        const added = Number(payload.imported || 0)
        setNotice({
          message: added > 0 ? fmt(t('notice.minedMany'), { n: added }) : t('notice.minedNone'),
          isError: false,
        })
      }

      /* The third source of joins: the SQL a project committed. The tool has
         existed since the start but nothing in the panel could reach it, so a
         reader had to call it by hand. The path is remembered like every other
         field on this page — a project does not move between sessions. */
      /* Sharing: export is a GET the browser saves as a file; import is two
         POSTs — preview first (pure, writes nothing) then confirm. Nothing here
         is remembered between mounts: a bundle can carry another team's table
         names, so neither the chosen file nor the preview goes to localStorage. */
      const shareSource = () => graphSource || (sources[0] && sources[0].id) || ''
      /* Resolved once per render so every action below sends the same datasource. */
      const shareTarget = shareSource()
      const bundleFailure = (data) => failureText(t, (data && data.error) || {}, t('share.error'))
      const exportBundle = async () => {
        setShareBusy(true)
        setShareError(null)
        try {
          const data = await apiGet(`/bundle/export?datasource=${encodeURIComponent(shareTarget)}`)
          if (!data || data.ok === false) {
            setShareError(bundleFailure(data))
            return
          }
          /* The host answers `{ok, bundle}`; the file is the bundle, not the
             envelope. Downloading the envelope made the two halves of this page
             disagree: the file held the joins and the notice beside the button
             counted `data.edges` — which lives one level down — and said "0 joins,
             0 scenes". Pasted back, that same file then failed as "unknown bundle
             schemaVersion None", so exporting and re-importing never worked. */
          const bundleValue = data.bundle && typeof data.bundle === 'object' ? data.bundle : data
          const blob = new Blob([JSON.stringify(bundleValue, null, 2)], { type: 'application/json' })
          const url = URL.createObjectURL(blob)
          const link = document.createElement('a')
          link.href = url
          link.download = `db-mcp-bundle-${Date.now()}.json`
          document.body.appendChild(link)
          link.click()
          link.remove()
          URL.revokeObjectURL(url)
          setShareNotice(
            fmt(t('share.exportDone'), {
              edges: (bundleValue.edges || []).length,
              scenes: (bundleValue.scenes || []).length,
            }),
          )
        } catch (error) {
          setShareError(String((error && error.message) || error))
        } finally {
          setShareBusy(false)
        }
      }
      const refreshCatalog = async () => {
        // The only action in this tab that opens a database connection, and it
        // reads catalog metadata only — a person asked for it by clicking. It
        // reads exactly the tables the chosen bundle mentions, so the answer
        // covers the joins being previewed and nothing else.
        setShareBusy(true)
        setShareError(null)
        setSharePreview(null)
        try {
          const data = await apiPost('/bundle/refresh-catalog', {
            datasource: shareTarget,
            schema: schemaValue(),
          })
          if (!data || data.ok === false) {
            setShareError(bundleFailure(data))
            return
          }
          // "read", "gone" and "never got to it" are three different answers and
          // the panel shows all three rather than one total. The timings come
          // along so the first refresh against a real database says what that
          // database costs instead of leaving the reader to guess from a total.
          setShareRefresh({
            checked: (data.checked || []).slice(0),
            missing: (data.missing || []).slice(0),
            notChecked: (data.notChecked || []).slice(0),
            // Per-table reason, so a name in the unread list can say whether the
            // budget ran out, the connection broke, or that one read failed.
            reasons: data.notCheckedReasons || {},
            savedAt: data.savedAt || null,
            schema: data.schema || null,
            timing: data.timing || null,
            limits: data.limits || null,
            timedOut: Boolean(data.timedOut),
          })
          // The watchdog can return a partial answer when a query hangs. Say so
          // plainly rather than letting a short "refreshed" line imply it finished.
          setShareNotice(
            data.timedOut
              ? fmt(t('share.refreshTimedOut'), { n: (data.checked || []).length })
              : fmt(t('share.catalogRefreshed'), {
                  read: (data.checked || []).length,
                  missing: (data.missing || []).length,
                  skipped: (data.notChecked || []).length,
                }),
          )
        } catch (error) {
          setShareError(String((error && error.message) || error))
        } finally {
          setShareBusy(false)
        }
      }
      const schemaValue = () => String(shareSchema || '').trim()
      /* A bundle arrives as a file (the export half writes one), so the picker
         is the whole entry point: it reads the file into `shareBundle` and every
         step below — parse, preview, confirm — works off that one string. */
      const bundleFileRef = React.useRef(null)
      const pickBundleFile = async (file) => {
        if (!file) return
        setShareError(null)
        setSharePreview(null)
        setShareNotice(null)
        try {
          const text = await file.text()
          setShareBundle(text)
          setShareFile(file.name || '')
        } catch (error) {
          setShareFile('')
          setShareError(fmt(t('share.fileUnreadable'), { name: file.name || '—' }))
        }
      }
      const parseBundle = () => {
        const text = String(shareBundle || '').trim()
        if (!text) return null
        try {
          const parsed = JSON.parse(text)
          /* Bundles written before the export shape was fixed are a whole host
             answer — `{ok, bundle}` — so a file downloaded back then still has
             to import. Accept both and hand the plain bundle on. */
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const inner = parsed.bundle
            if (inner && typeof inner === 'object' && parsed.schemaVersion === undefined) return inner
          }
          return parsed
        } catch (error) {
          setShareError(String((error && error.message) || error))
          return null
        }
      }
      /* The Python side answers `/bundle/preview` with `{ok, plan}` and
         `/bundle/import` with `{ok, applied, importId}`; every field the panel
         shows lives one level down. Reading them off the envelope made a preview
         of one join and one scene say "0 joins, 0 scenes" while the import below
         it really did write them. Unwrapping in one place keeps the two routes
         from drifting apart again, and still accepts a flat answer so an older
         or newer host still renders. */
      const sharePlan = (data) => {
        if (!data || typeof data !== 'object') return {}
        const inner = data.plan && typeof data.plan === 'object' ? data.plan : null
        const applied = data.applied && typeof data.applied === 'object' ? data.applied : null
        return { ...data, ...(inner || {}), ...(applied || {}) }
      }
      const previewBundle = async () => {
        const payload = parseBundle()
        if (!payload) {
          setShareError(t('share.needBundle'))
          return
        }
        setShareBusy(true)
        setShareError(null)
        setSharePreview(null)
        // The counts belong to the preview card that is about to appear; a notice
        // on top of it said the same sentence twice. Clearing the older notice
        // keeps the last message from a previous action from sitting there.
        setShareNotice(null)
        try {
          const data = await apiPost('/bundle/preview', {
            datasource: shareTarget,
            payload,
            respectStatus: shareRespectStatus,
            schema: schemaValue(),
          })
          if (!data || data.ok === false) {
            setShareError(bundleFailure(data))
            return
          }
          setSharePreview(data)
        } catch (error) {
          setShareError(String((error && error.message) || error))
        } finally {
          setShareBusy(false)
        }
      }
      const importBundleForReal = async () => {
        const payload = parseBundle()
        if (!payload) {
          setShareError(t('share.needBundle'))
          return
        }
        setShareBusy(true)
        setShareError(null)
        try {
          const data = await apiPost('/bundle/import', {
            datasource: shareTarget,
            payload,
            respectStatus: shareRespectStatus,
            expectedRevision: sharePlan(sharePreview).revision,
          })
          if (!data || data.ok === false) {
            setShareError(bundleFailure(data))
            if (data && data.error && data.error.code === 'stale_preview') {
              setSharePreview(null)
              setShareNotice(t('share.stalePreview'))
            }
            return
          }
          setShareLastImport(data.importId || '')
          const done = sharePlan(data)
          setShareNotice(fmt(t('share.importDone'), { imported: done.imported || 0, scenes: done.scenes || 0 }))
          setSharePreview(null)
          setShareBundle('')
          await loadGraph()
        } catch (error) {
          setShareError(String((error && error.message) || error))
        } finally {
          setShareBusy(false)
        }
      }
      /* Data-source sharing: a separate file with its own fingerprint, because
         the graph bundle's fingerprint covers edges only. Export posts the
         passphrase in the body (a query string would keep it in logs) and
         returns JSON the browser saves; import is preview (pure) then confirm,
         reusing the registry helpers on the host. */
      /* A datasource-bundle refusal carries its code beside the message rather
         than inside it, so the sentence can be translated (the backend's English
         is still kept as the detail). A 4xx throws, so the envelope is read off
         the thrown error's payload too. */
      const dsFailure = (data) => {
        const raw = data && data.error
        const failure =
          raw && typeof raw === 'object'
            ? raw
            : { message: String(raw || ''), code: (data && data.code) || '' }
        return failureText(t, failure, t('share.error'))
      }
      const dsFailureOf = (error) => {
        const payload = error && error.payload
        if (payload && typeof payload === 'object') return dsFailure(payload)
        return String((error && error.message) || error)
      }
      const exportDatasourceBundle = async () => {
        setDsBusy(true)
        setDsError(null)
        setDsNotice(null)
        try {
          /* The file carries the passwords in the clear: this is a hand-over
             between two machines the reader already trusts, and a sealed file
             only moved the problem to "now tell them the passphrase some other
             way". The route takes the ids it should carry and a `plaintext`
             switch; sending no ids still means the whole registry. */
          const wanted = dsPicked.filter((id) => sources.some((source) => source.id === id))
          const data = await apiPost('/datasources/export', {
            ids: wanted,
            plaintext: true,
          })
          if (!data || data.ok === false) {
            setDsError(dsFailure(data))
            return
          }
          const bundle = data.bundle && typeof data.bundle === 'object' ? data.bundle : data
          const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
          const url = URL.createObjectURL(blob)
          const link = document.createElement('a')
          link.href = url
          link.download = `db-mcp-datasources-${Date.now()}.json`
          document.body.appendChild(link)
          link.click()
          link.remove()
          URL.revokeObjectURL(url)
          setDsNotice(fmt(t('dsshare.exportDone'), { n: (bundle.sources || []).length }))
        } catch (error) {
          setDsError(dsFailureOf(error))
        } finally {
          setDsBusy(false)
        }
      }
      const dsFileRef = React.useRef(null)
      const pickDsFile = async (file) => {
        if (!file) return
        setDsError(null)
        setDsNotice(null)
        setDsPreview(null)
        try {
          const text = await file.text()
          const payload = JSON.parse(text)
          setDsBundle(payload && typeof payload === 'object' ? payload : null)
          setDsFile(file.name || '')
          if (!payload || typeof payload !== 'object' || Array.isArray(payload))
            setDsError(t('dsshare.notJson'))
        } catch (error) {
          setDsFile('')
          setDsBundle(null)
          setDsError(fmt(t('share.fileUnreadable'), { name: file.name || '—' }))
        }
      }
      const previewDsBundle = async () => {
        if (!dsBundle) return
        setDsBusy(true)
        setDsError(null)
        setDsNotice(null)
        setDsPreview(null)
        try {
          /* A file this panel wrote carries its passwords in the clear, so
             opening it needs nothing typed. A file sealed by an older version
             cannot be opened here at all; the route answers 400 with a code, and
             the sentence it becomes says so. */
          const data = await apiPost('/datasources/bundle/preview', {
            ...dsBundle,
          })
          if (!data || data.ok === false) {
            setDsError(dsFailure(data))
            return
          }
          setDsPreview(data)
        } catch (error) {
          setDsError(dsFailureOf(error))
        } finally {
          setDsBusy(false)
        }
      }
      const importDsBundle = async () => {
        if (!dsBundle) return
        setDsBusy(true)
        setDsError(null)
        try {
          const data = await apiPost('/datasources/bundle/import', {
            ...dsBundle,
            fingerprint: dsPreview && dsPreview.fingerprint,
          })
          if (!data || data.ok === false) {
            setDsError(dsFailure(data))
            if (data && data.error && /preview/.test(String(data.error)))
              setDsPreview(null)
            return
          }
          let notice = fmt(t('dsshare.importDone'), {
            imported: (data.imported || []).length,
            updated: (data.updated || []).length,
          })
          if ((data.withPassword || []).length)
            notice += ` ${fmt(t('dsshare.savedPassword'), { names: data.withPassword.join(', ') })}`
          if ((data.needsPassword || []).length)
            notice += ` ${fmt(t('dsshare.needsPassword'), { names: data.needsPassword.join(', ') })}`
          setDsNotice(notice)
          setDsPreview(null)
          setDsBundle(null)
          setDsFile('')
          await load()
        } catch (error) {
          setDsError(dsFailureOf(error))
        } finally {
          setDsBusy(false)
        }
      }

      const undoBundleImport = async () => {
        if (!shareLastImport) return
        setShareBusy(true)
        setShareError(null)
        try {
          const data = await apiPost('/bundle/undo', { datasource: shareTarget, importId: shareLastImport })
          if (!data || data.ok === false) {
            setShareError(bundleFailure(data))
            return
          }
          setShareLastImport('')
          setShareNotice(t('share.undoDone'))
          await loadGraph()
        } catch (error) {
          setShareError(String((error && error.message) || error))
        } finally {
          setShareBusy(false)
        }
      }

      /* A verdict is an internal token; a reader should see what it meant, not
         the word "ok" or "too_many".

         `too_many` is the verdict all three reject reasons share, so on its own
         it reads as "the system found too many rows" — a complaint about the
         database rather than a decision the reader just made. When a reason
         came with it, say the reason and keep the row count as the parenthetical
         evidence: "wrong column (matched too many rows)". */
      const tooManyText = (reason) =>
        reason === 'wrong_column'
          ? t('verdict.tooManyWrongColumn')
          : reason === 'needs_condition'
            ? t('verdict.tooManyNeedsCondition')
            : reason === 'not_unique'
              ? t('verdict.tooManyNotUnique')
              : t('verdict.tooMany')

      const verdictText = (verdict, reason) =>
        verdict === 'ok'
          ? t('verdict.ok')
          : verdict === 'too_many'
            ? tooManyText(reason)
            : verdict === 'missing'
              ? t('verdict.missing')
              : verdict === 'irrelevant'
                ? t('verdict.irrelevant')
                : verdict === 'withdrawn'
                  ? t('verdict.withdrawn')
                  : String(verdict || '')

      const sendFeedback = (edge, verdict, reason) =>
        graphAction(
          '/relations/feedback',
          { edge_id: edge.id, verdict, reason: reason || undefined },
          fmt(t('notice.verdict'), { verdict: verdictText(verdict, reason) }),
        )

      const saveCondition = (edge, condition) =>
        graphAction(
          '/relations/condition',
          { edge_id: edge.id, condition },
          condition ? t('notice.conditionSet') : t('notice.conditionCleared'),
        )

      const removeEdge = (edge) => graphAction('/relations/delete', { edge_id: edge.id }, t('notice.edgeDeleted'))

      const proposeEdge = async () => {
        const draft = graphForm || {}
        const payload = await graphAction('/relations/propose', {
          from_table: draft.from_table || '',
          from_column: draft.from_column || '',
          to_table: draft.to_table || '',
          to_column: draft.to_column || '',
          condition: draft.condition || undefined,
          note: draft.note || undefined,
        })
        if (payload) {
          /* The server reports `created: false` when the edge was already there
             and the call only touched it. Saying "added" then is a small lie that
             makes a reader think the graph grew. */
          const already = payload.created === false || payload.reopened === true
          setNotice({ message: already ? t('notice.edgeExisted') : t('notice.edgeProposed'), isError: false })
          setGraphForm(null)
          setGraphOpen('')
        }
      }

      /** The datasource the trace page walks: the pick, else the first one. */
      const traceTarget = React.useMemo(() => {
        if (traceSource && sources.some((item) => item.id === traceSource)) return traceSource
        return sources[0] ? sources[0].id : ''
      }, [traceSource, sources])

      /** The scenes of this datasource. A scene is a named table list, so it can
       * only ever narrow a walk — it never adds a join the graph does not hold. */
      const loadScenes = React.useCallback(async () => {
        if (!traceTarget) {
          setScenes([])
          setSceneIds(null)
          return
        }
        try {
          const payload = await apiGet(`/scenes?datasource=${encodeURIComponent(traceTarget)}`)
          const list = payload && payload.ok !== false && Array.isArray(payload.scenes) ? payload.scenes : []
          setScenes(list)
          /* This listing is the only authority on which scenes exist, so a pick
             it does not name is dropped. A listing that failed is no authority
             at all — it leaves the ids unknown rather than empty, because
             otherwise a refused or dropped call would read as "every scene is
             gone" and wipe a pick that is still perfectly good. */
          setSceneIds(payload && payload.ok === false ? null : list.map((scene) => String(scene.id)))
        } catch {
          setScenes([])
          setSceneIds(null)
        }
      }, [traceTarget])

      React.useEffect(() => {
        if (tab !== 'trace') return
        void loadScenes()
      }, [tab, loadScenes])

      /* The pick outlives the scene it names: it is remembered in the browser
         and the scene can be deleted from the Scenes page, another window, or
         the files on disk. Left alone, the next walk sends that dead id and the
         service answers `unknown scene`. So the pick is checked against every
         fresh listing and dropped when its scene is no longer in one. */
      React.useEffect(() => {
        if (!sceneIds) return
        if (!traceScene) return
        if (sceneIds.indexOf(String(traceScene)) !== -1) return
        setTraceScene('')
        writePanel({ traceScene: '' })
      }, [sceneIds, traceScene])

      /** The datasource the Scenes page edits: the pick, else the first one. */
      const sceneTarget = React.useMemo(() => {
        if (sceneSource && sources.some((item) => item.id === sceneSource)) return sceneSource
        return sources[0] ? sources[0].id : ''
      }, [sceneSource, sources])

      /** The same listing the trace page reads, but kept for the Scenes page.
       *
       * Each row already carries the joins among its members and the members no
       * join reaches — the server derives both from the relation graph, so this
       * page never has to guess at an edge to draw one. */
      const loadSceneRows = React.useCallback(async () => {
        if (!sceneTarget) {
          setSceneRows([])
          return
        }
        setSceneBusy(true)
        setSceneError(null)
        setSceneNotice(null)
        try {
          const payload = await apiGet(`/scenes?datasource=${encodeURIComponent(sceneTarget)}`)
          if (payload && payload.ok === false) {
            setSceneRows([])
            setSceneError(failureText(t, payload.error, t('scene.catalogEmpty')))
            return
          }
          const rows = payload && payload.ok !== false && Array.isArray(payload.scenes) ? payload.scenes : []
          setSceneRows(rows)
          /* Re-seed the open draft from what came back, so the ids and the
             derived fields on screen are the stored ones rather than a stale
             copy of the row that was clicked. */
          setScenePicked((current) => {
            if (!current) return ''
            return rows.some((scene) => scene.id === current) ? current : ''
          })
        } catch (error) {
          setSceneRows([])
          const body = (error && error.payload) || {}
          setSceneError(failureText(t, body.error || body, (error && error.message) || ''))
        } finally {
          setSceneBusy(false)
        }
      }, [sceneTarget, t])

      React.useEffect(() => {
        if (tab !== 'scenes') return
        void loadSceneRows()
      }, [tab, loadSceneRows])

      /* The draft follows the picked row. A rename or a table change lives in
         `sceneEdit` until Save, and `sceneDirty` is what tells the reader that
         leaving the row would throw that away. A draft that is still new is left
         alone: it has no row to follow. */
      React.useEffect(() => {
        if (sceneNew) return
        if (!scenePicked) {
          setSceneEdit(null)
          setSceneDirty(false)
          return
        }
        const row = sceneRows.find((scene) => scene.id === scenePicked) || null
        setSceneEdit(
          row
            ? {
                id: row.id,
                name: row.name || '',
                note: row.note || '',
                tables: (row.tables || []).slice(),
                /* Stages and business keys travel with the draft, or picking a
                   row would silently drop what the previous row carried. */
                stages: (row.stages || []).slice(),
                aliases: row.aliases || {},
                inputAlias: row.inputAlias || '',
                weakMatch: (row.weakMatch || []).slice(),
              }
            : null,
        )
        setSceneDirty(false)
        setSceneDeleteAsk(false)
        setSceneAddOpen(false)
        setSceneLinkFor('')
        setScenePreview(null)
        setSceneZeroAck(false)
        setScenePreviewError(null)
      }, [sceneNew, scenePicked, sceneRows])

      /* The edges of the edited datasource, fetched only when a scene is open and
         an isolated member would otherwise have no explanation. A read of the same
         relation graph the Relations page shows — never a write. */
      const loadSceneGraph = React.useCallback(async () => {
        if (!sceneTarget) {
          setSceneGraph(null)
          return
        }
        try {
          const payload = await apiGet(`/relations?datasource=${encodeURIComponent(sceneTarget)}`)
          if (payload && payload.ok === false) {
            setSceneGraph({ edges: [], counts: null, total: 0 })
            return
          }
          setSceneGraph({
            edges: Array.isArray(payload.edges) ? payload.edges : [],
            counts: payload.counts || null,
            total: payload.total || 0,
          })
        } catch {
          setSceneGraph({ edges: [], counts: null, total: 0 })
        }
      }, [sceneTarget])

      const sceneHasIsolated = Boolean(sceneEdit && sceneEdit.id && sceneRows.find((scene) => scene.id === sceneEdit.id && (scene.isolated || []).length))
      React.useEffect(() => {
        if (tab !== 'scenes' || !sceneHasIsolated) return
        void loadSceneGraph()
      }, [tab, sceneHasIsolated, loadSceneGraph])

      /* A business-key row offers a column picker for every member table, so the
         columns of all of them are read as soon as a scene is open — not only of
         the one table whose candidate list someone happened to expand. The key is
         the member list, so a table added or removed re-reads; loadSceneColumns
         keeps its own "already read" guard. Columns are dropped when the
         datasource changes, because a name from another catalogue would offer
         columns that table does not have. */
      const sceneMemberKey = ((sceneEdit && sceneEdit.tables) || []).map((name) => foldName(name)).sort().join('|')
      React.useEffect(() => {
        setSceneColumns({})
      }, [sceneTarget])
      React.useEffect(() => {
        if (tab !== 'scenes' || !sceneMemberKey) return
        for (const name of (sceneEdit && sceneEdit.tables) || []) void loadSceneColumns(name)
      }, [tab, sceneMemberKey, sceneTarget])

      /** Try the draft's business keys against a value before they are saved.
       * The catalogue is read live by the server; nothing here can run SQL. The
       * draft is sent as-is, so a key that has not been saved yet is still tried. */
      const previewSceneAliases = async () => {
        const draft = sceneEdit || {}
        const value = String(scenePreviewValue || '').trim()
        if (!value) {
          setScenePreviewError(t('scene.needValue'))
          return
        }
        /* A key with no column picked yet is a name the user just typed — it
           cannot locate anything, so it is not sent. What is left is the real
           draft: aliases + members, no scene_id, so the server never reads a
           saved scene behind the editor's back. */
        const aliases = {}
        for (const [name, entries] of Object.entries(draft.aliases || {})) {
          const columns = (entries || [])
            .filter((item) => item && String(item.table || '').trim() && String(item.column || '').trim())
            .map((item) => ({ table: String(item.table).trim(), column: String(item.column).trim() }))
          if (columns.length > 0) aliases[name] = columns
        }
        if (Object.keys(aliases).length === 0) {
          setScenePreviewError(t('scene.noTrialKeys'))
          setScenePreview(null)
          return
        }
        setScenePreviewBusy(true)
        setScenePreviewError(null)
        setSceneZeroAck(false)
        try {
          const payload = await apiPost('/scenes/preview-aliases', {
            datasource: sceneTarget,
            aliases,
            tables: Array.isArray(draft.tables) ? draft.tables : [],
            value,
            limit: 10,
          })
          if (payload && payload.ok === false) {
            const failure = payload.error || {}
            setScenePreviewError(failureText(t, failure, 'preview_aliases failed'))
            setScenePreview(null)
            return
          }
          setScenePreview({ value: (payload && payload.value) || value, keys: (payload && payload.keys) || [] })
        } catch (error) {
          const body = (error && error.payload) || {}
          setScenePreviewError(failureText(t, body.error || body, (error && error.message) || ''))
        } finally {
          setScenePreviewBusy(false)
        }
      }

      /** The columns of one member table, read once and kept by name. */
      const loadSceneColumns = React.useCallback(
        async (table) => {
          const name = String(table || '').trim()
          if (!name || !sceneTarget) return
          if (sceneColumns[name]) return
          try {
            const payload = await apiGet(
              `/schema?datasource=${encodeURIComponent(sceneTarget)}&table=${encodeURIComponent(name)}`,
            )
            const columns = payload && Array.isArray(payload.columns) ? payload.columns : []
            setSceneColumns((current) => (current[name] ? current : { ...current, [name]: columns }))
          } catch {
            setSceneColumns((current) => (current[name] ? current : { ...current, [name]: [] }))
          }
        },
        [sceneTarget, sceneColumns],
      )

      /** The catalogue of the edited datasource: only table names, read through
       * list_tables. Nothing here can run a statement. */
      const loadSceneCatalog = React.useCallback(async () => {        if (!sceneTarget) {
          setSceneCatalog(null)
          return
        }
        try {
          const payload = await apiGet(`/schema?datasource=${encodeURIComponent(sceneTarget)}`)
          if (payload && payload.ok === false) {
            setSceneCatalogError(failureText(t, payload.error, t('scene.catalogEmpty')))
            setSceneCatalog([])
            return
          }
          setSceneCatalogError(null)
          setSceneCatalog(Array.isArray(payload.tables) ? payload.tables : [])
        } catch (error) {
          const body = (error && error.payload) || {}
          setSceneCatalogError(failureText(t, body.error || body, (error && error.message) || ''))
          setSceneCatalog([])
        }
      }, [sceneTarget, t])

      React.useEffect(() => {
        if (tab !== 'scenes' || !sceneAddOpen) return
        void loadSceneCatalog()
      }, [tab, sceneAddOpen, loadSceneCatalog])

      /** Patch the draft on screen; it is only written when Save is pressed. */
      const patchScene = (changes) => {
        setSceneEdit((current) => (current ? { ...current, ...changes } : current))
        setSceneDirty(true)
        /* A preview describes the keys and members it was run against. If either
           changes, the numbers on screen are someone else's answer — clear them
           and the acknowledgement that went with them. */
        if (Object.prototype.hasOwnProperty.call(changes, 'aliases') || Object.prototype.hasOwnProperty.call(changes, 'tables')) {
          setScenePreview(null)
          setSceneZeroAck(false)
          setScenePreviewError(null)
        }
      }

      /* Business-key editing keeps the draft shape the store accepts: an object
         of key name to [{table, column}]. A key with no column yet is a key the
         user has just named — it is written only once a column is filled in, so a
         half-typed key cannot reach the file. */
      const aliasEntries = (aliases, key) => ((aliases || {})[key] || []).map((item) => ({ ...item }))
      const setAliasColumn = (key, table, column) => {
        const current = sceneEdit || {}
        const aliases = { ...(current.aliases || {}) }
        const entries = aliasEntries(aliases, key).filter((item) => foldName(item.table) !== foldName(table))
        if (String(column || '').trim()) entries.push({ table, column: String(column).trim() })
        if (entries.length === 0) delete aliases[key]
        else aliases[key] = entries
        patchScene({ aliases })
      }
      const renameAlias = (from, to) => {
        const current = sceneEdit || {}
        const name = String(to || '').trim()
        const aliases = { ...(current.aliases || {}) }
        const entries = aliasEntries(aliases, from)
        delete aliases[from]
        if (name) aliases[name] = entries
        patchScene({
          aliases,
          inputAlias: foldName(current.inputAlias) === foldName(from) ? name : current.inputAlias,
        })
      }
      const addAlias = () => {
        const current = sceneEdit || {}
        const aliases = { ...(current.aliases || {}) }
        let name = `${t('scene.aliasDefault')} ${Object.keys(aliases).length + 1}`
        let index = 1
        while (aliases[name]) {
          index += 1
          name = `${t('scene.aliasDefault')} ${Object.keys(aliases).length + index}`
        }
        aliases[name] = []
        patchScene({ aliases })
      }
      const removeAlias = (key) => {
        const current = sceneEdit || {}
        const aliases = { ...(current.aliases || {}) }
        delete aliases[key]
        /* A weak link is keyed by stage name, never by business-key name —
           removing a key must leave every weak link untouched. */
        patchScene({
          aliases,
          inputAlias: foldName(current.inputAlias) === foldName(key) ? '' : current.inputAlias,
        })
      }

      const startNewScene = () => {
        setScenePicked('')
        setSceneNew(true)
        setSceneEdit({ id: '', name: '', note: '', tables: [], stages: [], aliases: {}, inputAlias: '', weakMatch: [] })
        setSceneDirty(true)
        setSceneError(null)
        setSceneDeleteAsk(false)
        setSceneAddOpen(true)
      }

      /** One write path for create and update: `scene_id` makes it a rename,
       * its absence lets save_scene match the name (and update that scene). */
      const saveSceneDraft = async () => {
        const draft = sceneEdit || {}
        const name = String(draft.name || '').trim()
        if (!name) {
          setSceneError(t('scene.needName'))
          return
        }
        if (!draft.tables || draft.tables.length === 0) {
          setSceneError(t('scene.keepOne'))
          return
        }
        /* A business key that found nothing is not an error — the value may
           simply not be in this dataset yet — but it must be acknowledged before
           it is written down, so a typo cannot become a silent dead key. */
        const zeroHits = ((scenePreview && scenePreview.keys) || []).filter(
          (item) => item.alias && (item.zeroHits === true || (!item.hits && !item.warning)),
        )
        if (zeroHits.length > 0 && !sceneZeroAck) {
          setSceneError(fmt(t('scene.zeroHitsNeedAck'), { keys: zeroHits.map((item) => item.alias).join('、') }))
          return
        }
        setSceneBusy(true)
        setSceneError(null)
        try {
          const payload = await apiPost('/scenes/save', {
            datasource: sceneTarget,
            scene_id: draft.id || undefined,
            name,
            /* An empty string, not omitted: the store treats a missing note as
               "leave it alone", so a note could never be cleared from here. */
            note: String(draft.note || '').trim(),
            tables: draft.tables,
            /* Stages and business keys are optional, but an explicit empty value
               is how the editor clears them — the store treats a missing value as
               "leave it alone". Aliases are an object of key name to columns. */
            stages: Array.isArray(draft.stages) ? draft.stages : [],
            aliases: draft.aliases && typeof draft.aliases === 'object' ? draft.aliases : {},
            input_alias: String(draft.inputAlias || '').trim(),
            weak_match: Array.isArray(draft.weakMatch) ? draft.weakMatch : [],
          })
          if (payload && payload.ok === false) {
            const failure = payload.error || {}
            /* A "saved" line left over from an earlier save would sit right beside
               this refusal and read as if the write had gone through anyway. */
            setNotice(null)
            setSceneError(failureText(t, failure, 'save_scene failed'))
            return
          }
          const saved = (payload && payload.scene) || null
          setSceneError(null)
          setNotice({ message: fmt(t('scene.saved'), { name }), isError: false })
          setSceneNew(false)
          await loadSceneRows()
          setSceneDirty(false)
          if (saved && saved.id) setScenePicked(saved.id)
          /* The trace page keeps its own copy of the list. */
          void loadScenes()
        } catch (error) {
          const body = (error && error.payload) || {}
          setSceneError(failureText(t, body.error || body, (error && error.message) || ''))
        } finally {
          setSceneBusy(false)
        }
      }

      const deleteSceneDraft = async () => {
        const draft = sceneEdit || {}
        if (!draft.id) return
        setSceneBusy(true)
        setSceneError(null)
        try {
          const payload = await apiPost('/scenes/delete', { datasource: sceneTarget, scene_id: draft.id })
          if (payload && payload.ok === false) {
            const failure = payload.error || {}
            setSceneError(failureText(t, failure, 'delete_scene failed'))
            return
          }
          setNotice({ message: fmt(t('scene.deleted'), { name: draft.name }), isError: false })
          setScenePicked('')
          setSceneNew(false)
          setSceneEdit(null)
          setSceneDeleteAsk(false)
          /* The trace page keeps its own pick, and the row just deleted may be
             it. Clearing it here saves the reader a walk that would only fail
             with `unknown scene`. */
          if (String(traceScene) === String(draft.id)) {
            setTraceScene('')
            writePanel({ traceScene: '' })
          }
          await loadSceneRows()
          void loadScenes()
        } catch (error) {
          const body = (error && error.payload) || {}
          setSceneError(failureText(t, body.error || body, (error && error.message) || ''))
        } finally {
          setSceneBusy(false)
        }
      }

      /** A member is a table name; removing one edits the draft, not the store. */
      const addSceneTable = (table) => {
        const name = String(table || '').trim()
        if (!name) return
        const current = (sceneEdit && sceneEdit.tables) || []
        if (current.some((item) => String(item).toLowerCase() === name.toLowerCase())) return
        patchScene({ tables: current.concat(name) })
      }

      const removeSceneTable = (table) => {
        const wanted = String(table || '').toLowerCase()
        const current = sceneEdit || {}
        const kept = (current.tables || []).filter((item) => String(item).toLowerCase() !== wanted)
        /* Stages are declared over a member; a stage whose table just left the
           scene cannot locate anything. Business keys name member columns too,
           and a weak match points at a member column. Drop the references with
           the member instead of leaving a save-time error the editor cannot fix
           (there is no stage editor in this panel). */
        const stages = (current.stages || []).filter((s) => String(s.table || '').toLowerCase() !== wanted)
        const aliases = {}
        for (const [name, entries] of Object.entries(current.aliases || {})) {
          const keptEntries = (entries || []).filter((c) => String(c.table || '').toLowerCase() !== wanted)
          if (keptEntries.length) aliases[name] = keptEntries
        }
        const inputAlias = aliases[current.inputAlias] ? current.inputAlias : ''
        const weakMatch = (current.weakMatch || []).filter((w) => {
          const targetTable = String(w.toColumn || '').split('.')[0].toLowerCase()
          return String(w.fromStage || '').toLowerCase() !== wanted && targetTable !== wanted
        })
        patchScene({ tables: kept, stages, aliases, inputAlias, weakMatch })
        setSceneNotice(fmt(t('scene.memberRemoved'), { name: table }))
      }

      /** Go to the Relations page with one join open.
       *
       * The scene page decides which member to connect; the graph is where that
       * decision is written, so every "add a join" ends up here rather than in a
       * second copy of the edge model. */
      const openInGraph = (edgeId, preset) => {
        remember('graphSource', setGraphSource)(sceneTarget)
        remember('graphFilter', setGraphFilter)('all')
        setGraphOpen(edgeId || '')
        setGraphForm(preset || null)
        setGraphCondition('')
        setGraphReason('')
        setView({ mode: 'graph' })
        if (!edgeId || typeof document === 'undefined') return
        /* The row is painted on the next frame, so the scroll waits for it
           instead of guessing a delay that is right on one machine only. */
        const settle = (left) => {
          const host = document.getElementById(`dbmcp-edge-${edgeId}`)
          if (host && typeof host.scrollIntoView === 'function') {
            host.scrollIntoView({ block: 'center', behavior: 'smooth' })
            return
          }
          if (left > 0) setTimeout(() => settle(left - 1), 40)
        }
        settle(12)
      }

      /** The join form, prefilled with the member that has no confirmed edge. The
       * reader still fills the other end — the panel has no way to guess it. */
      const addLinkFor = (table) => openInGraph('', { from_table: String(table || ''), from_column: '', to_table: '', to_column: '' })

      /** A candidate the panel can prove from the catalogue: same column name on
       * another member, a type that can be compared. Clicking one only fills the
       * form — the join is still proposed and still starts out pending. */
      const addJoinFrom = (candidate) =>
        openInGraph('', {
          from_table: String((sceneLinkFor && candidate && candidate.fromTable) || sceneLinkFor || ''),
          from_column: String((candidate && candidate.fromColumn) || ''),
          to_table: String((candidate && candidate.table) || ''),
          to_column: String((candidate && candidate.column) || ''),
        })

      /** Take an outside table into the scene, so the join the reader just saw can
       * be drawn between two members. It is an ordinary save of the membership
       * list — no edge is written, and the join is untouched. */
      const adoptIntoScene = async (table) => {
        const draft = sceneEdit
        const name = String(table || '').trim()
        if (!draft || !name || !draft.id) return
        const tables = (draft.tables || []).slice()
        if (tables.some((item) => String(item).toLowerCase() === name.toLowerCase())) return
        tables.push(name)
        setSceneBusy(true)
        setSceneError(null)
        try {
          const payload = await apiPost('/scenes/save', {
            datasource: sceneTarget,
            scene_id: draft.id,
            name: String(draft.name || '').trim(),
            note: String(draft.note || '').trim(),
            tables,
          })
          if (payload && payload.ok === false) {
            const failure = payload.error || {}
            setSceneError(failureText(t, failure, 'save_scene failed'))
            return
          }
          await loadSceneRows()
          setSceneDirty(false)
          void loadScenes()
        } catch (error) {
          const body = (error && error.payload) || {}
          setSceneError(failureText(t, body.error || body, (error && error.message) || ''))
        } finally {
          setSceneBusy(false)
        }
      }

      /** Follow one value; the panel never sends a statement, only a value.
       *
       * `confirmSlow` is the user saying yes to a full table scan the previous
       * run refused to pay for. Nothing else in the panel can set it.
       *
       * `startAt` lets a candidate row in the result start the walk again from
       * that column: the same value, a different entry. It is how the reader
       * moves the start instead of re-typing the table and column by hand. */
      const runTrace = async (confirmSlow, startAt) => {
        const value = String(traceValue || '').trim()
        if (!value) {
          setTraceError(t('trace.needValue'))
          return
        }
        // What the reader ticked in the confirmation bar: edge ids, because an
        // approved hop is a specific hop, not a blanket "yes". A bare `true` is
        // only still accepted from the old single-step button.
        const approved = Array.isArray(confirmSlow)
          ? confirmSlow.filter((item) => typeof item === 'string' && item.trim())
          : []
        const entryTable = startAt && startAt.table ? startAt.table : traceTable.trim()
        const entryColumn = startAt && startAt.column ? startAt.column : traceColumn.trim()
        /* A candidate button names the schema the catalogue resolved, and the
           server splits `schema.table` back out, so a two-schema source walks the
           copy the reader picked instead of whichever one comes first. */
        const entrySchema = startAt && startAt.schema ? String(startAt.schema) : ''
        setTraceBusy(true)
        setTraceError(null)
        setTraceOpen('')
        setTraceFolded([])
        setTraceFocus(0)
        setTraceZoom(1)
        try {
          const payload = await apiPost('/trace', {
            value,
            datasource: traceTarget,
            entry_table: entrySchema ? `${entrySchema}.${entryTable}` : entryTable || undefined,
            entry_column: entryColumn || undefined,
            direction: traceDirection,
            confirm_slow: approved.length ? approved : confirmSlow === true ? true : undefined,
            scene: traceScene || undefined,
          })
          if (payload && payload.ok === false) {
            const failure = payload.error || {}
            /* The scene was deleted between the listing and this walk — by the
               Scenes page in another window, or by hand. Dropping the pick and
               re-reading the list is what makes the next press work; saying so
               beats the bare `unknown scene: s_xxx` the service sent. */
            if (/^unknown scene\b/.test(String(failure.message || ''))) {
              setTraceScene('')
              writePanel({ traceScene: '' })
              void loadScenes()
              setTraceError(t('trace.sceneGone'))
              setTrace(null)
              return
            }
            setTraceError(failureText(t, failure, payload.message || 'trace_by_key failed'))
            setTrace(null)
            return
          }
          setTrace(payload || null)
          // One decision, not one per step: tick the smallest table by default so
          // the cheap end of the list is one click away, and leave the rest to the
          // reader rather than pre-approving five full scans.
          const targets = (payload && Array.isArray(payload.confirmTargets) && payload.confirmTargets) || []
          const sized = targets.filter((item) => item && typeof item.rowEstimate === 'number' && item.edge)
          setTraceApproved(sized.length ? [sized.slice().sort((a, b) => a.rowEstimate - b.rowEstimate)[0].edge] : [])
        } catch (error) {
          const body = (error && error.payload) || {}
          setTraceError(failureText(t, body.error || body, body.message || (error && error.message) || ''))
          setTrace(null)
        } finally {
          setTraceBusy(false)
        }
      }

      /** Judge one step of the walk; the edge it travelled is the thing judged. */
      const judgeStep = async (edgeId, verdict, reason) => {
        setNotice(null)
        try {
          const payload = await apiPost('/relations/feedback', {
            datasource: traceTarget,
            edge_id: edgeId,
            verdict,
            reason: reason || undefined,
          })
          if (payload && payload.ok === false) {
            const failure = payload.error || {}
            setNotice({ message: failureText(t, failure, 'feedback failed'), isError: true })
            return
          }
          setNotice({ message: fmt(t('notice.verdict'), { verdict: verdictText(verdict, reason) }), isError: false })
          setTraceOpen('')
          await runTrace()
        } catch (error) {
          const body = (error && error.payload) || {}
          setNotice({ message: failureText(t, body.error || body, (error && error.message) || ''), isError: true })
        }
      }

      /** Drafted value of the long-text policy while the select is open. */
      const [textPolicyDraft, setTextPolicyDraft] = React.useState(undefined)

      /** Drafted retention count while its number box is being typed into. */
      const [retentionDraft, setRetentionDraft] = React.useState(undefined)

      /** The stored count of rotated segments to keep; 0 means "keep everything".
          `settings` is the same object the allow-write switch reads, filled by
          `load()`. */
      const retentionSegments = () =>
        Number.isInteger(settings && settings.auditRetentionSegments) ? settings.auditRetentionSegments : 0

      /** Save the retention count; the server clamps it to 0…200. */
      const commitRetentionSegments = async () => {
        const next = Number(retentionDraft)
        // `Number('')` is 0, so an emptied box must be refused rather than
        // silently read as "keep everything".
        if (retentionDraft === undefined || String(retentionDraft).trim() === '' || !Number.isInteger(next) || next < 0 || next > 200) {
          setRetentionDraft(undefined)
          return
        }
        if (next === retentionSegments()) return
        try {
          await apiPost('/settings', { auditRetentionSegments: next })
          setRetentionDraft(undefined)
          setNotice({ message: t('audit.retentionSaved'), isError: false })
          await load()
        } catch (error) {
          setRetentionDraft(undefined)
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /** Save the chosen long-text policy; the server clamps invalid values. */
      const commitTextPolicy = async () => {
        const next = textPolicyDraft !== undefined ? textPolicyDraft : (tools && tools.textPolicy) || 'auto'
        if (next === ((tools && tools.textPolicy) || 'auto')) return
        try {
          await apiPost('/settings', { textPolicy: next })
          setTextPolicyDraft(undefined)
          setNotice({ message: t('render.textSaved'), isError: false })
          await load()
        } catch (error) {
          setTextPolicyDraft(undefined)
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /* The SQL page's one action.
       *
       * The statement is the only free text in the whole panel, so this is the
       * one place where what leaves the browser was typed rather than built.
       * Everything else in the body is a field the page owns: the ticked ids
       * (`sqlTargetsFor`, which drops a tick whose source has since been
       * deleted rather than posting an id the server would refuse), and the row
       * cap its own box states — clamped by `sqlRowCap`, which is why the route
       * can whitelist them and nothing here has to invent a request shape.
       *
       * The consent flag travels on EVERY request, not only when the box is
       * drawn. The server decides whether the statement changes data; the page
       * cannot tell, and a control that guessed would either block a safe read or
       * wave through a write. `false` is the honest answer, and the server
       * ignores the flag for a statement that needs no confirmation. */
      /* Catalog and column reads for the completion. Neither is part of the
         statement's action: the catalog comes from the host's on-disk table
         cache, and a column list is the existing schema route. */
      const loadSqlCatalog = async (ids) => {
        const wanted = Array.isArray(ids) ? ids.filter(Boolean) : []
        if (!wanted.length) return
        try {
          const payload = await apiGet(sqlCatalogPath(wanted))
          const got = (payload && payload.sources) || {}
          /* A source whose cache is empty is read by the page itself, not
             left as advice to go open its Structure view. The in-flight mark
             goes in the same update as the answer, or the effect would see a
             fresh `missing` for one frame and start a second read. */
          const cold = wanted.filter(
            (id) => got[id] && got[id].missing === true && got[id].filling !== true && !got[id].error,
          )
          setSqlCatalog((current) => {
            const merged = { sources: { ...(current.sources || {}), ...got } }
            return cold.length ? sqlCatalogFilling(merged, cold) : merged
          })
          if (cold.length) void fillSqlCatalog(cold)
        } catch {
          /* A page that cannot read the cache still runs statements. What is
             written down here is the honest answer — this source has no table
             names to offer — and it is also the thing that stops the effect
             from asking again on every render. The note that carries it holds
             a retry, and the retry drops the entry so the read is attempted
             again. */
          setSqlCatalog((current) => sqlCatalogFailed(current, wanted))
        }
      }

      /* One metadata read per cold source, through the route the Structure view
         already uses: `list_tables` is what writes the catalog cache back, so
         the fill ends where the cache lives. The reply is not trusted to be the
         final shape — the catalog route is re-read for the canonical entry
         (merged per-schema files, columns, `truncated`), and if it still says
         `missing` the write-back did not happen, which is a failure worth a
         retry rather than a spinner that never stops. */
      const fillSqlCatalog = async (ids) => {
        const wanted = Array.isArray(ids) ? ids.filter(Boolean) : []
        if (!wanted.length) return
        setSqlCatalog((current) => sqlCatalogFilling(current, wanted))
        await Promise.all(
          wanted.map(async (id) => {
            const fallback = fmt(t('sql.suggestCold'), { source: id })
            try {
              const reply = await apiGet(sqlCatalogFillPath(id))
              const read = sqlCatalogFillRead(reply)
              if (read.error) {
                const text = failureText(t, read.error === true ? {} : read.error, fallback)
                setSqlCatalog((current) => sqlCatalogFillFailed(current, [id], text))
                return
              }
              const back = await apiGet(sqlCatalogPath([id]))
              const got = (back && back.sources && back.sources[id]) || null
              if (!got || got.missing === true) {
                setSqlCatalog((current) => sqlCatalogFillFailed(current, [id], fallback))
                return
              }
              setSqlCatalog((current) => ({ sources: { ...(current.sources || {}), [id]: got } }))
            } catch (error) {
              const body = (error && error.payload) || {}
              const text = failureText(t, body.error || body, body.message || (error && error.message) || fallback)
              setSqlCatalog((current) => sqlCatalogFillFailed(current, [id], text))
            }
          }),
        )
      }

      /* Dropping the entry puts the id back among the missing, and bumping the
         counter makes that a change the effect can see even when the read
         answers with the same "nothing cached" as last time. One press is one
         request; a source that will never answer costs one per press, which is
         the reader's own doing. */
      const retrySqlCatalog = (source) => {
        const id = String(source)
        setSqlCatalog((current) => {
          const next = { ...(current.sources || {}) }
          delete next[id]
          return { sources: next }
        })
        setSqlCatalogRetry((count) => count + 1)
      }

      const loadSqlColumns = async (source, table) => {
        const key = String(source) + '\u0000' + String(table)
        setSqlColumns((current) => sqlColumnsOpening(current, key))
        try {
          const payload = await apiGet(sqlColumnPath(source, table))
          /* The rule lives in `sqlColumnRead`: a `ok: false` reply and an empty
             column list are both failures, and both must land as a note with a
             retry rather than as "this table has no columns". */
          const read = sqlColumnRead(payload)
          if (read.error) {
            const text = failureText(t, read.error === true ? {} : read.error, t('sql.suggestErrorShort'))
            setSqlColumns((current) => sqlColumnError(current, key, text))
            return
          }
          setSqlColumns((current) => sqlColumnLoaded(current, key, read.columns))
        } catch (error) {
          const body = (error && error.payload) || {}
          const text = failureText(t, body.error || body, body.message || (error && error.message) || '')
          setSqlColumns((current) => sqlColumnError(current, key, text))
        }
      }

      const runSql = async () => {
        const sqlTargets = sqlTargetsFor(sqlTicked, sources)
        if (!sqlTargets.length) {
          setSqlError(t('sql.noSource'))
          return
        }
        const sqlConsent = sqlConsentOn
        setSqlBusy(true)
        setSqlError(null)
        try {
          const payload = await apiPost('/sql', {
            sql: sqlStatement,
            datasources: sqlTargets,
            max_rows: sqlRowCap(sqlRows),
            merge: true,
            confirm_no_transaction: sqlConsent,
          })
          if (payload && payload.ok === false) {
            /* An all-fail fan-out is `ok: false` **with** a full `sources`
               array, so the per-source detail is right there in the answer.
               Dropping the result kept only the flattened summary sentence and
               threw away the cards that say which source said what — the very
               detail a reader needs when every source fails. The panel draws
               them regardless of the flag; the run only has to keep them. */
            setSqlError(failureText(t, payload.error || {}, payload.message || 'execute_sql_many failed'))
            setSqlResult(payload)
            return
          }
          setSqlResult(payload || null)
        } catch (error) {
          const body = (error && error.payload) || {}
          setSqlError(failureText(t, body.error || body, body.message || (error && error.message) || ''))
          setSqlResult(null)
        } finally {
          setSqlBusy(false)
        }
      }

      /* One pure call decides the whole list; the page only performs the two
         side effects it asks for. `forced` is Ctrl+Space, `dismissed` is Escape,
         and everything else is derived from the text and the caret. */
      const sqlSuggestion = sqlSuggest({
        text: sqlStatement,
        caret: sqlCaret,
        catalog: sqlCatalog,
        columns: sqlColumns,
        forced: sqlSuggestForced,
      })
      const sqlSuggestOpen = sqlSuggestDismissed ? false : sqlSuggestion.open
      const sqlSuggestAt = Math.max(0, Math.min(sqlSuggestion.items.length - 1, sqlSuggestIndex))
      /* Which catalog ids are still waiting on a read. A source whose read
         failed carries `missing: true`, so it is not asked again on every
         render; the missing ids are in the dependency string as well, so that
         a tick added while the tab is already `sql` fires this, and so that
         `retrySqlCatalog` — which drops the entry — fires it again. `tab`, not
         `state.tab`: the active tab is derived from `view.mode`, and
         `state.tab` would always be undefined, so switching into the page
         would never re-run this. */
      const sqlCatalogMissing = sqlCatalogWanted(sqlTargetsFor(sqlTicked, sources), sqlCatalog.sources)
      React.useEffect(() => {
        if (tab !== 'sql') return
        if (sqlCatalogMissing.length) void loadSqlCatalog(sqlCatalogMissing)
      }, [tab, sqlTicked.join(','), sources.length, sqlCatalogMissing.join(','), sqlCatalogRetry])
      /* Columns: only for what the last suggestion said was missing. `needs` is
         empty while a table is loading or has failed, so this cannot loop. */
      React.useEffect(() => {
        for (const need of sqlNeedsUnique(sqlSuggestion.needs)) void loadSqlColumns(need.source, need.table)
      }, [sqlSuggestion.needs.map((need) => need.source + '\u0000' + need.table).join('|')])

      const acceptSqlSuggestion = (item) => {
        if (!item) return
        const start = Math.max(0, Math.min(sqlStatement.length, Number(item.start) || 0))
        const end = Math.max(start, Math.min(sqlStatement.length, Number(item.end) || 0))
        const insert = String(item.insert || '')
        remember('sqlStatement', setSqlStatement)(sqlStatement.slice(0, start) + insert + sqlStatement.slice(end))
        setSqlCaret(start + insert.length)
        /* `sqlCaret` is only what the next computation reads. The box's own
           selection has to be moved for real, or the next character typed lands
           where the caret used to be — accepting `select` over `sel` and then
           pressing space gave `sel ect`. A controlled textarea does not adopt a
           programmatic `value` change's end position, so the offset is parked
           here and applied after the render that carries the new text. */
        sqlPendingCaret.current = start + insert.length
        setSqlSuggestIndex(0)
        setSqlSuggestDismissed(false)
        setSqlSuggestForced(false)
      }

      /* Runs after the box has the text the accept produced: the browser has
         already restored its own selection by then, so this is the moment to
         overwrite it. Not `useLayoutEffect` — a synchronous pre-paint hook would
         be the tidier choice in a browser, but it is one more React surface than
         the panel needs, and the caret is corrected before the next keypress
         either way. */
      React.useEffect(() => {
        const pending = sqlPendingCaret.current
        if (!sqlApplyCaret(sqlBoxRef.current, pending)) return
        sqlPendingCaret.current = null
      }, [sqlStatement])

      const retrySqlColumns = (source, table) => {
        const key = String(source) + '\u0000' + String(table)
        setSqlColumns((current) => {
          const next = { ...current }
          delete next[key]
          return next
        })
      }

      /* How long one statement may run, edited in seconds even though the file
         stores milliseconds: a minute-granularity is what a person thinks in
         here, and 300000 is a number nobody types confidently. The stored value
         stays in milliseconds because that is what the Python child and the
         JSON-RPC deadline both use. */
      const STATEMENT_TIMEOUT_DEFAULT_SECONDS = 30
      const STATEMENT_TIMEOUT_MAX_SECONDS = 86400

      /** Drafted value, in seconds, while the field is being edited. */
      const [statementTimeoutDraft, setStatementTimeoutDraft] = React.useState(undefined)

      const statementTimeoutMs = (tools && Number.isInteger(tools.statementTimeoutMs)) ? tools.statementTimeoutMs : STATEMENT_TIMEOUT_DEFAULT_SECONDS * 1000

      const statementTimeoutSeconds = () => Math.round(statementTimeoutMs / 1000)

      /** Save the statement limit; 0 means the statement is never interrupted. */
      const commitStatementTimeout = async () => {
        const draft = statementTimeoutDraft === undefined ? '' : String(statementTimeoutDraft).trim()
        if (draft === '') {
          setStatementTimeoutDraft(undefined)
          return
        }
        const seconds = Number(draft)
        if (!Number.isInteger(seconds) || seconds < 0 || seconds > STATEMENT_TIMEOUT_MAX_SECONDS) {
          setStatementTimeoutDraft(undefined)
          return
        }
        if (seconds * 1000 === statementTimeoutMs) {
          setStatementTimeoutDraft(undefined)
          return
        }
        try {
          await apiPost('/settings', { statementTimeoutMs: seconds * 1000 })
          setStatementTimeoutDraft(undefined)
          setNotice({ message: t('render.timeoutSaved'), isError: false })
          await load()
        } catch (error) {
          setStatementTimeoutDraft(undefined)
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /** Save one default row count; the server clamps it to its own cap. */
      const commitLimit = async (limit) => {
        const raw = Number(limitDraft[limit.key])
        if (!Number.isInteger(raw) || raw < limit.min || raw > limit.max) {
          setLimitDraft({ ...limitDraft, [limit.key]: String(limit.value) })
          return
        }
        if (raw === limit.value) return
        const next = { ...((tools && tools.limits) || {}), [limit.key]: raw }
        try {
          await apiPost('/settings', { limits: next })
          setLimitDraft({ ...limitDraft, [limit.key]: undefined })
          setNotice({ message: t('tools.limitSaved'), isError: false })
          await load()
        } catch (error) {
          setLimitDraft({ ...limitDraft, [limit.key]: String(limit.value) })
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /** Save one cost threshold; the server clamps it to the same range. */
      const commitCost = async (rule) => {
        const raw = Number(costDraft[rule.key])
        if (!Number.isInteger(raw) || raw < rule.min || raw > rule.max) {
          const fallback = costValues[rule.key]
          setCostDraft({ ...costDraft, [rule.key]: fallback === undefined ? undefined : String(fallback) })
          return
        }
        if (raw === costValues[rule.key]) return
        const next = { ...costValues, [rule.key]: raw }
        try {
          await apiPost('/settings', { cost: next })
          setCostDraft({ ...costDraft, [rule.key]: undefined })
          setNotice({ message: t('cost.saved'), isError: false })
          await load()
        } catch (error) {
          setCostDraft({ ...costDraft, [rule.key]: String(costValues[rule.key]) })
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /** Save one catalog or connection limit; the server clamps it to the same range. */
      const commitCatalogLimit = async (rule) => {
        const raw = Number(catalogDraft[rule.key])
        if (!Number.isInteger(raw) || raw < rule.min || raw > rule.max) {
          const fallback = catalogValues[rule.key]
          setCatalogDraft({ ...catalogDraft, [rule.key]: fallback === undefined ? undefined : String(fallback) })
          return
        }
        if (raw === catalogValues[rule.key]) return
        const next = { ...catalogValues, [rule.key]: raw }
        try {
          await apiPost('/settings', { catalog: next })
          setCatalogDraft({ ...catalogDraft, [rule.key]: undefined })
          /* This card lives on Tools, but the Share banner is drawn only on the
             Share tab — a save announced there would happen in silence. */
          setNotice({ message: t('catalog.saved'), isError: false })
          await load()
        } catch (error) {
          setCatalogDraft({ ...catalogDraft, [rule.key]: String(catalogValues[rule.key]) })
          setNotice({ message: String((error && error.message) || error), isError: true })
        }
      }

      /* One save for however many names are flipping. A group switch moves nine
         tools at once, and nine round trips would leave the page showing a
         half-applied state if one of them lost a race with the next click. */
      const toggleTools = async (names, on, label) => {
        const off = new Set(tools && Array.isArray(tools.disabled) ? tools.disabled : [])
        for (const name of names) {
          if (on) off.delete(name)
          else off.add(name)
        }
        const next = [...off]
        setBusy(true)
        setNotice(null)
        try {
          await apiPost('/settings', { disabledTools: next })
          setNotice({
            message: label
              ? on
                ? fmt(t('tools.groupOn'), { name: label })
                : fmt(t('tools.groupOff'), { name: label })
              : on
                ? fmt(t('tools.on'), { name: names[0] })
                : fmt(t('tools.off'), { name: names[0] }),
            isError: false,
          })
          await load()
        } catch (error) {
          setNotice({ message: String((error && error.message) || error), isError: true })
        } finally {
          setBusy(false)
        }
      }

      const toggleTool = (name, on) => toggleTools([name], on)

      /* Written out rather than built from the group id: the i18n guard counts
         literal translation calls, so a key assembled from a template would look
         unused and a key it could not see would look missing. */
      const groupLabel = (id) =>
        id === 'connection'
          ? t('tools.group.connection')
          : id === 'catalog'
            ? t('tools.group.catalog')
            : id === 'query'
              ? t('tools.group.query')
              : id === 'graph'
                ? t('tools.group.graph')
                : id === 'trace'
                  ? t('tools.group.trace')
                  : id === 'scenes'
                    ? t('tools.group.scenes')
                    : t('tools.group.other')

      /* A folded group keeps its heading — the switch, the name and the count
         all stay readable, which is the whole point of folding one: the reader
         is saying "I know what is in there, leave it alone". */
      const toggleToolGroupFolded = (id) => {
        const next = toolsFolded.includes(id)
          ? toolsFolded.filter((item) => item !== id)
          : toolsFolded.concat(id)
        setToolsFolded(next)
        writePanel({ toolsFolded: next })
      }

      /* Six sections, one arrow each, was still six clicks to put the card away
         at the end of the day. These two are the same move over the whole list:
         fold every heading, or open every heading — an id that is already in the
         state it asks for is left alone, so the result is the stated one rather
         than a toggle of the first section that happened to differ. */
      const toolGroupIds = (Array.isArray(tools && tools.groups) && tools.groups.length ? tools.groups : []).map(
        (group) => String(group.id),
      )

      const setEveryToolGroupFolded = (folded) => {
        const next = folded ? toolGroupIds : []
        setToolsFolded(next)
        writePanel({ toolsFolded: next })
      }

      /** Declared groups plus any group that a source already carries. */
      const groupNames = sourceGroupNames(sources, data && data.groups)

      const reportError = (error) => {
        setNotice({ message: String((error && error.message) || error), isError: true })
      }

      const createGroup = async () => {
        const name = groupDraft.trim()
        if (!name) return
        try {
          await apiPost('/groups/save', { name })
          setGroupDraft('')
          setNotice({ message: t('notice.groupSaved').replace('{name}', name), isError: false })
          load()
        } catch (error) {
          reportError(error)
        }
      }

      const renameGroup = async () => {
        if (!editingGroup) return
        const name = String(editingGroup.name || '').trim()
        if (!name) return
        try {
          await apiPost('/groups/save', { name, from: editingGroup.from })
          setEditingGroup(null)
          setNotice({ message: t('notice.groupSaved').replace('{name}', name), isError: false })
          load()
        } catch (error) {
          reportError(error)
        }
      }

      /** A source keeps its id; double-clicking the name only changes the label. */
      const renameSource = async () => {
        if (!renamingSource) return
        const name = String(renamingSource.name || '').trim()
        const source = sources.find((item) => item.id === renamingSource.id)
        if (!source || !name) {
          setRenamingSource(null)
          return
        }
        try {
          await apiPost('/datasources/save', {
            id: source.id,
            name,
            kind: source.kind,
            readOnly: source.readOnly,
            tags: source.tags,
            group: source.group,
            config: source.config,
          })
          setRenamingSource(null)
          setNotice({ message: t('notice.saved').replace('{name}', name), isError: false })
          load()
        } catch (error) {
          reportError(error)
        }
      }

      const removeGroup = async (name) => {
        if (pendingGroupDelete !== name) {
          setPendingGroupDelete(name)
          return
        }
        setPendingGroupDelete(null)
        try {
          await apiPost('/groups/delete', { name })
          setNotice({ message: t('notice.groupDeleted').replace('{name}', name), isError: false })
          load()
        } catch (error) {
          reportError(error)
        }
      }

      /* The same rename and delete state every grouped list edits through. */
      const sourceGroupTools = {
        editingGroup,
        setEditingGroup,
        renameGroup,
        removeGroup,
        pendingGroupDelete,
        setPendingGroupDelete,
      }

      /**
       * Drop the tick from rows that were just moved as a block. Dragging a row
       * that was not checked leaves the existing selection alone — the user did
       * not ask to move those.
       */
      const clearMovedSelection = (moved) => {
        const allMoved = moved.length > 0 && moved.every((id) => selected.includes(id))
        if (allMoved) setSelected([])
      }

      /**
       * Move a dragged block into a group.
       *
       * `ids` is usually one row, but grabbing a checked row drags every checked
       * row, so the call takes the whole block and the backend moves them in one
       * write.
       */
      const moveToGroup = async (ids, name) => {
        const list = Array.isArray(ids) ? ids : [ids]
        if (list.length === 0) return
        try {
          await apiPost('/datasources/bulk', { action: 'group', ids: list, group: name })
          const label = name || t('group.unassigned')
          setNotice({
            message:
              list.length > 1
                ? t('notice.movedMany').replace('{n}', String(list.length)).replace('{group}', label)
                : t('notice.moved').replace('{group}', label),
            isError: false,
          })
          clearMovedSelection(list)
          load()
        } catch (error) {
          reportError(error)
        }
      }

      /**
       * Dropping a block onto a row: adopt that row's group, then sit above or
       * below it. A multi-row drag stays in one piece and keeps its own order.
       */
      const dropOnRow = async (movedIds, target, after = false, keepSelection = false) => {
        const moving = (Array.isArray(movedIds) ? movedIds : [movedIds]).filter((id) => id && id !== target.id)
        if (moving.length === 0) return
        try {
          const group = String(target.group || '').trim()
          const leaving = moving.some((id) => {
            const row = sources.find((item) => item.id === id)
            return row && String(row.group || '').trim() !== group
          })
          if (leaving) {
            await apiPost('/datasources/bulk', { action: 'group', ids: moving, group })
          }
          const ids = reorderForDrop(sources.map((item) => item.id), moving, target.id, after)
          await apiPost('/datasources/reorder', { ids })
          setDragIds([])
          if (!keepSelection) clearMovedSelection(moving)
          load()
        } catch (error) {
          reportError(error)
        }
      }

      const toggleGroup = (items) => {
        const ids = items.map((item) => item.id)
        const allChecked = ids.length > 0 && ids.every((id) => selected.includes(id))
        setPendingBulkDelete(false)
        setSelected((prev) => (allChecked ? prev.filter((id) => !ids.includes(id)) : [...new Set([...prev, ...ids])]))
      }

      /** Everything the strip and the list need to know about health. */
      const failedSources = sources.filter(probeFailed)

      const visibleSources = sources.filter((source) => {
        if (filter === 'failed' && !probeFailed(source)) return false
        if (filter.indexOf('group:') === 0 && String(source.group || '').trim() !== filter.slice(6)) return false
        return sourceMatches(source, query)
      })

      /* "All of them" means all of what is on screen: with a search or a chip
         narrowing the list, selecting everything would touch rows the reader
         cannot see. The button therefore takes the visible set as the selection
         and gives it back when the whole of it is already checked, so what is
         selected is always what was pointed at. With nothing narrowed that is
         every source there is. */
      const visibleIds = visibleSources.map((source) => source.id)
      const allVisible = visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id))
      const narrowing = filter !== 'all' || query.trim() !== ''
      const listedSections =
        sources.length === 0 && groupNames.length === 0
          ? []
          : sourceGroupSections(visibleSources, groupNames, narrowing)
      const foldableGroups = listedSections.map((section) => section.name)
      const allGroupsFolded = foldableGroups.length > 0 && foldableGroups.every((name) => collapsed.includes(name))
      const foldAllGroups = () => {
        if (foldableGroups.length === 0 || allGroupsFolded) return
        const next = collapsed.slice()
        for (const name of foldableGroups) {
          if (!next.includes(name)) next.push(name)
        }
        rememberCollapsed(next)
      }
      const unfoldAllGroups = () => {
        if (collapsed.length === 0) return
        rememberCollapsed([])
      }

      const toggleVisible = () => {
        setPendingBulkDelete(false)
        setSelected(allVisible ? [] : visibleIds.slice())
      }

      /* One row renderer for both pages. `picking` is the SQL page's selection
         state (ticked ids, busy, toggle); the Data sources page leaves it null
         and keeps its own selection. The write/DDL switches and probe status
         belong to the Data sources page only — the SQL picker reuses the card
         without them. */
      const renderItem = (source, picking = null) => {
        const choosing = Boolean(picking)
        const probeInfo = source.lastProbe
        const failed = !choosing && probeFailed(source)
        const checked = choosing ? picking.ticked.includes(source.id) : selected.includes(source.id)
        const dragging = dragIds.includes(source.id)
        /* A source whose stored configuration cannot connect says so on its own
           row, whatever the last probe found — a missing database name is not
           something the user should have to rediscover by pressing Test. */
        const rowErrors = choosing ? [] : sourceErrors(source)
        const titleNode =
          renamingSource && renamingSource.id === source.id
            ? h(
                'form',
                {
                  className: 'dbmcp-item-rename',
                  onClick: (event) => event.stopPropagation(),
                  onSubmit: (event) => {
                    event.preventDefault()
                    void renameSource()
                  },
                },
                h(TextInput, {
                  value: renamingSource.name,
                  onChange: (value) => setRenamingSource({ id: source.id, name: value }),
                  autoFocus: true,
                  onKeyDown: (event) => {
                    if (event.key === 'Escape') setRenamingSource(null)
                  },
                }),
                h('button', { type: 'submit', className: 'dbmcp-btn is-small is-primary' }, t('group.save')),
                h(
                  'button',
                  { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setRenamingSource(null) },
                  t('group.cancel'),
                ),
              )
            : h(
                'div',
                { className: 'dbmcp-item-name' },
                h(
                  'span',
                  {
                    className: 'is-renamable',
                    title: t('group.renameHint'),
                    onDoubleClick: (event) => {
                      event.stopPropagation()
                      setRenamingSource({ id: source.id, name: source.name || source.id })
                    },
                  },
                  source.name || source.id,
                ),
                /* The engine already shows as the kind badge to the left of
                   the row, so the name line no longer repeats it. */
                choosing
                  ? null
                  : h(Switch, {
                      checked: source.readOnly === false,
                      label: source.readOnly === false ? t('sources.readwrite') : t('sources.readonly'),
                      title: source.readOnly === false ? t('action.lockSource') : t('action.unlockSource'),
                      disabled: busy,
                      onChange: () => {
                        void toggleReadOnly(source)
                      },
                    }),
                // DDL is its own switch, right beside the writable one. It
                // only means anything while the source is writable, so hide
                // it entirely until the writable switch is turned on.
                !choosing && source.readOnly === false
                  ? h(Switch, {
                      checked: source.allowDdl === true,
                      label: t('sources.ddl'),
                      title: source.allowDdl === true ? t('sources.ddlHint') : t('sources.ddlBlockedHint'),
                      disabled: busy,
                      onChange: () => {
                        void askDdl(source)
                      },
                    })
                  : null,
                source.secretBroken === true
                  ? h('span', { className: 'dbmcp-note is-broken' }, t('sources.secretBroken'))
                  : null,
              )
        const grip = h(
          'span',
          {
            className: 'dbmcp-grip',
            title: t('group.dragHint'),
            draggable: true,
            onDragStart: (event) => {
              /* Grabbing a checked row drags the whole checked block, so the
                 selection is the drag: one row, or all of them. */
              const batch = checked ? (choosing ? picking.ticked.slice() : selected.slice()) : [source.id]
              setDragIds(batch)
              try {
                event.dataTransfer.setData('text/plain', source.id)
                event.dataTransfer.setData('application/x-dbmcp-rows', JSON.stringify(batch))
                event.dataTransfer.effectAllowed = 'move'
                const row = event.currentTarget.closest('.dbmcp-item')
                if (row) event.dataTransfer.setDragImage(row, 16, 16)
              } catch (error) {
                /* some shells hand out a read-only dataTransfer; dragIds still carries the block */
              }
            },
            onDragEnd: () => setDragIds([]),
          },
          h('span', { className: 'dbmcp-grip-dots', 'aria-hidden': 'true' }),
        )
        const afterMeta = choosing || failed
          ? null
          : rowErrors.length > 0
            ? h(
                'div',
                { className: 'dbmcp-probe is-error' },
                '⚠ ' + rowErrors.map((problem) => problemText(t, problem)).join(' · '),
              )
            : h(
                'div',
                { className: 'dbmcp-probe ' + (probeInfo ? (probeInfo.ok ? 'is-ok' : 'is-error') : '') },
                probeInfo ? '● ' + probeInfo.message : t('sources.neverProbed'),
              )
        const actions = h(
          'div',
          { className: 'dbmcp-item-actions', onClick: (event) => event.stopPropagation() },
          h(
            'button',
            { type: 'button', className: 'dbmcp-btn is-small is-plain', disabled: probing === source.id, onClick: () => probe(source) },
            probing === source.id ? t('action.testing') : t('action.test'),
          ),
          h('button', { type: 'button', className: 'dbmcp-btn is-small is-plain', onClick: () => setView({ mode: 'schema', source }) }, t('action.schema')),
          h('button', { type: 'button', className: 'dbmcp-btn is-small is-plain', onClick: () => setView({ mode: 'edit', source }) }, t('action.edit')),
          h(
            'button',
            {
              type: 'button',
              className: 'dbmcp-btn is-small is-plain is-danger',
              onClick: () => remove(source),
              onBlur: () => setPendingDelete((prev) => (prev === source.id ? null : prev)),
            },
            pendingDelete === source.id ? t('action.deleteConfirm') : t('action.delete'),
          ),
        )
        const footer = failed
          ? h(
              'div',
              { className: 'dbmcp-item-failure' },
              h('span', { className: 'dbmcp-fail-tri', 'aria-hidden': 'true' }, '⚠'),
              h(
                'span',
                { className: 'dbmcp-fail-text' },
                fmt(t('sources.failedLine'), {
                  message: probeInfo
                    ? failureText(t, { code: probeInfo.code, message: probeInfo.message }, t('state.failed'))
                    : t('state.failed'),
                }),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small is-plain',
                  title: t('action.copyErrorHint'),
                  onClick: (event) => {
                    event.stopPropagation()
                    void copyProbe(source)
                  },
                },
                copiedId === source.id ? t('action.copied') : t('action.copyError'),
              ),
            )
          : null
        return h(SourceRow, {
          key: source.id,
          t,
          source,
          checked,
          disabled: choosing ? picking.busy === true : false,
          onToggle: (id) => {
            if (choosing) picking.onToggle(id)
            else toggleSelected(id)
          },
          stateClass:
            (dragging ? ' is-dragging' : '') +
            (dropMark && dropMark.id === source.id ? (dropMark.after ? ' is-drop-after' : ' is-drop-before') : '') +
            (failed ? ' is-failed' : ''),
          rowProps: {
            onDragOver: (event) => {
              if (dragIds.length === 0 || dragging) return
              event.preventDefault()
              event.stopPropagation()
              /* Landing below the middle of a row means "after this one". */
              const rect = event.currentTarget.getBoundingClientRect()
              const after = event.clientY > rect.top + rect.height / 2
              if (!dropMark || dropMark.id !== source.id || dropMark.after !== after) {
                setDropMark({ id: source.id, after })
              }
            },
            onDragLeave: () => setDropMark((prev) => (prev && prev.id === source.id ? null : prev)),
            onDrop: (event) => {
              event.preventDefault()
              event.stopPropagation()
              const after = Boolean(dropMark && dropMark.id === source.id && dropMark.after)
              setDropMark(null)
              if (dragIds.length === 0 || dragging) return
              void dropOnRow(dragIds, source, after, choosing)
            },
          },
          grip,
          titleNode,
          afterMeta,
          actions: choosing ? null : actions,
          footer,
          copied: copiedChip === source.id,
          onCopy: copyId,
        })
      }

      const renderGroupCreate = () =>
        h(
          'form',
          {
            className: 'dbmcp-group-create',
            onSubmit: (event) => {
              event.preventDefault()
              void createGroup()
            },
          },
          h(TextInput, {
            value: groupDraft,
            onChange: setGroupDraft,
            placeholder: t('group.newPlaceholder'),
            title: t('group.new'),
          }),
          h('button', { type: 'submit', className: 'dbmcp-btn is-small', disabled: !groupDraft.trim() }, t('group.add')),
        )

      const renderList = () => {
        if (sources.length === 0 && groupNames.length === 0) {
          return h(
            'div',
            { className: 'dbmcp-empty' },
            h('strong', null, t('sources.empty.title')),
            h('p', null, t('sources.empty.body')),
          )
        }
        if (visibleSources.length === 0) {
          return h('div', { className: 'dbmcp-empty' }, h('strong', null, t('sources.noMatch')))
        }
        /* An empty group still earns its section: it is the drop target for
           "put this here". The shared list also drops the heading when the only
           section is the unnamed bucket. */
        return h(SourceGroupList, {
          t,
          sections: listedSections,
          collapsed,
          onToggleGroup: toggleFolded,
          checkedIds: selected,
          onToggleGroupItems: toggleGroup,
          renderItem: (item) => renderItem(item),
          dragIds,
          onDragEnd: () => setDragIds([]),
          onDropItems: (ids, name) => void moveToGroup(ids, name),
          groupTools: sourceGroupTools,
          allowDelete: true,
        })
      }

      const renderBulk = () => {
        if (selected.length === 0) return null
        const count = selected.length
        return h(
          'div',
          { className: 'dbmcp-bulk' },
          h('span', { className: 'dbmcp-bulk-count' }, t('bulk.selected').replace('{n}', String(count))),
          h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: busy, onClick: () => runBulk('test') }, t('bulk.test')),
          h(
            'button',
            { type: 'button', className: 'dbmcp-btn is-small', disabled: busy, onClick: () => runBulk('readOnly', { readOnly: true }) },
            t('bulk.readonly'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dbmcp-btn is-small',
              disabled: busy,
              onClick: () => void bulkWritable(),
            },
            t('bulk.readwrite'),
          ),
          h(
            'div',
            { className: 'dbmcp-bulk-group' },
            h(TextInput, {
              value: bulkGroup,
              onChange: setBulkGroup,
              placeholder: t('bulk.groupPlaceholder'),
              title: t('bulk.group'),
            }),
            h(
              'button',
              { type: 'button', className: 'dbmcp-btn is-small', disabled: busy, onClick: () => runBulk('group', { group: bulkGroup }) },
              t('bulk.apply'),
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dbmcp-btn is-small is-danger',
              disabled: busy,
              onClick: () => bulkDelete(),
              onBlur: () => setPendingBulkDelete(false),
            },
            pendingBulkDelete ? t('bulk.deleteConfirm').replace('{n}', String(count)) : t('bulk.delete'),
          ),
          h(
            'button',
            { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setSelected([]) },
            t('bulk.clear'),
          ),
        )
      }

      const renderStatus = () =>
        h(StatusStrip, {
          t,
          data,
          sources,
          failedSources,
          groupNames,
          filter,
          /* The search box and the chip are part of the position the panel
             returns to, so they are written through. */
          setFilter: remember('filter', setFilter),
          query,
          setQuery: remember('query', setQuery),
        })

      /** `stdio` stays lowercase (it is an abbreviation of standard I/O); HTTP is an acronym. */
      const transportLabel = (transport) =>
        transport === 'stdio' ? 'stdio' : String(transport || '').toUpperCase()

      /** One row per outside client: detected, configured, stdio or HTTP in one click. */
      const renderClientRow = (client) =>
        h(
          'div',
          { className: 'dbmcp-client', key: client.id },
          h(
            'div',
            { className: 'dbmcp-client-main' },
            h('span', { className: 'dbmcp-client-name' }, client.label),
            h('span', { className: 'dbmcp-hint dbmcp-mono' }, client.file || ''),
          ),
          client.configured
            ? h('span', { className: 'dbmcp-pill is-open' }, `${t('clients.configured')}${client.transport ? ` · ${transportLabel(client.transport)}` : ''}`)
            : h(
                'span',
                { className: 'dbmcp-hint' },
                /* An entry that exists but names another runtime is neither set up
                   nor missing — it would start, and it would start the wrong copy. */
                client.elsewhere ? t('clients.elsewhere') : client.exists ? t('clients.notConfigured') : t('clients.noFile'),
              ),
          h(
            'div',
            { className: 'dbmcp-client-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'dbmcp-btn is-small',
                disabled: clientBusy === `${client.id}:stdio`,
                onClick: () => configureClient(client, 'stdio'),
              },
              clientBusy === `${client.id}:stdio` ? t('clients.working') : t('clients.writeStdio'),
            ),
            /* The HTTP endpoint is DSH's own second transport: the plugin starts
               it for its stdio child. Standalone there is no such child, and
               /clients/configure refuses transport=http, so the button would only
               offer an error. */
            standalone
              ? null
              : h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small',
                    disabled: clientBusy === `${client.id}:http`,
                    onClick: () => configureClient(client, 'http'),
                  },
                  clientBusy === `${client.id}:http` ? t('clients.working') : t('clients.writeHttp'),
                ),
          ),
        )

      /** The HTTP card: the URL to paste, the port, and who is already wired up. */
      const renderClients = () =>
        h(
          Card,
          {
            title: t('clients.title'),
            aside: h(
              'span',
              { className: standalone ? 'dbmcp-pill' : http && http.running ? 'dbmcp-pill is-open' : 'dbmcp-pill' },
              /* Without DSH there is no shared endpoint to be running or
                 stopped, so the pill says what this page does instead. */
              standalone
                ? t('clients.stdioOnly')
                : http && http.running
                  ? t('clients.running')
                  : t('clients.stopped'),
            ),
          },
          h('p', { className: 'dbmcp-hint' }, t('clients.hint')),
          /* The shared HTTP endpoint exists only because DSH serves its own stdio
             child through it. Nothing starts it without DSH: /http/status
             answers 404 and /http/start is refused, so the address, the port and
             the button are absent rather than present and dead. */
          standalone
            ? null
            : h(
            'div',
            { className: 'dbmcp-endpoint' },
            h('code', { className: 'dbmcp-endpoint-url' }, (http && http.url) || (clients && clients.url) || '—'),
            h(
              'div',
              { className: 'dbmcp-endpoint-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small',
                  onClick: () => copyEndpoint((http && http.url) || (clients && clients.url) || ''),
                },
                copiedEndpoint ? t('clients.copied') : t('clients.copy'),
              ),
              h(
                'label',
                { className: 'dbmcp-port-label' },
                h('span', null, t('clients.port')),
                h('input', {
                  className: 'dbmcp-input dbmcp-port',
                  inputMode: 'numeric',
                  placeholder: String((settings && settings.httpPort) || 8765),
                  value: portDraft,
                  onChange: (event) => setPortDraft(event.target.value),
                }),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small',
                  disabled: busy,
                  onClick: () => controlHttp(http && http.running ? 'stop' : 'start'),
                },
                http && http.running ? t('clients.stop') : t('clients.start'),
              ),
            ),
          ),
          !standalone && http && http.error ? h('p', { className: 'dbmcp-hint is-error' }, http.error) : null,
          h(
            'div',
            { className: 'dbmcp-clients' },
            (clients && clients.clients ? clients.clients : []).map(renderClientRow),
          ),
          h('p', { className: 'dbmcp-hint' }, standalone ? t('clients.stdioOnlyNote') : t('clients.stdioNote')),
        )

      /** Share a graph with another machine: one JSON bundle, a preview, then a confirm. */
      const renderShare = () => {
        // One unwrap for every field below: the preview answer carries them under
        // `plan`, and reading the envelope is what made this page claim "0 joins".
        const plan = sharePlan(sharePreview)
        const conflicts = plan.conflicts || []
        const sceneConflicts = plan.sceneConflicts || []
        const stale = plan.stale || []
        const planScenes = plan.scenes || 0
        const downgraded = plan.downgraded || []
        // Literal t() calls so the i18n dead-key check can see every reason.
        // The first eight are the *import* reasons: why a sender's confirmation
        // was lowered to pending. The last three are a refresh's own reasons and
        // are labelled in the refresh block below — one map keeps the dead-key
        // check able to see all of them.
        const downgradeReason = {
          missing_table: t('share.reason.missing_table'),
          missing_column: t('share.reason.missing_column'),
          type_incompatible: t('share.reason.type_incompatible'),
          not_checked: t('share.reason.not_checked'),
          pending_all: t('share.reason.pending_all'),
          stale_cache: t('share.reason.stale_cache'),
          ambiguous_schema: t('share.reason.ambiguous_schema'),
          column_in_other_schema: t('share.reason.column_in_other_schema'),
          budget: t('share.reason.budget'),
          connection: t('share.reason.connection'),
          statement: t('share.reason.statement'),
        }
        // Why one table was not read. The server sends a per-table reason
        // (`budget` / `connection` / `statement`); without this a reader sees a
        // list of names and cannot tell a timeout from a broken connection.
        const refreshReason = (name) => {
          const reasons = (shareRefresh && shareRefresh.reasons) || {}
          const code = reasons[name]
          return code && downgradeReason[code] ? ` — ${downgradeReason[code]}` : ''
        }
        // How old is the cached directory? The server stamps it on every write;
        // a stamp older than seven days is only a hint, never enough to vouch
        // for a sender's confirmation.
        const catalogSavedAt = plan.catalogSavedAt
        const catalogAge = (() => {
          if (!catalogSavedAt) return null
          const saved = Date.parse(catalogSavedAt)
          if (!Number.isFinite(saved)) return null
          return Math.max(0, Date.now() - saved)
        })()
        const catalogStale = Boolean(plan.catalogStale)
        // Which schema answered. The server says so explicitly because a table
        // may have been found in another cached schema than the configured one.
        const catalogSchema = plan.catalogSchema
        // Tables the last refresh could not reach at all. They are unknown, not
        // absent, and the preview must not call them missing.
        const catalogUnread = plan.catalogNotChecked || []
        const catalogAgeText = (() => {
          if (catalogAge === null) return t('share.noCatalog')
          const minutes = Math.floor(catalogAge / 60000)
          const amount = minutes >= 1440 ? `${Math.floor(minutes / 1440)}d` : `${Math.max(1, minutes)}m`
          return fmt(t('share.catalogAge'), { age: amount })
        })()
        return h(
          Card,
          { title: t('share.title'), className: 'is-share' },
          h('p', { className: 'dbmcp-hint' }, t('share.hint')),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h('span', { className: 'dbmcp-label' }, t('share.source')),
            h(
              'select',
              {
                className: 'dbmcp-select',
                value: shareSource(),
                'aria-label': t('share.source'),
                onChange: (event) => remember('graphSource', setGraphSource)(event.target.value),
              },
              sources.map((source) => h('option', { key: source.id, value: source.id }, source.name || source.id)),
            ),
          ),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h(
              'button',
              { type: 'button', className: 'dbmcp-btn is-primary', disabled: shareBusy, onClick: () => void exportBundle() },
              t('share.export'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dbmcp-btn',
                disabled: shareBusy || !shareTarget,
                title: t('share.refreshCatalogHint'),
                onClick: () => void refreshCatalog(),
              },
              t('share.refreshCatalog'),
            ),
          ),
          h(
            'label',
            { className: 'dbmcp-cell' },
            h('span', { className: 'dbmcp-label' }, t('share.schemaLabel')),
            h('input', {
              className: 'dbmcp-input',
              value: shareSchema,
              placeholder: t('share.schemaPlaceholder'),
              'aria-label': t('share.schemaLabel'),
              onChange: (event) => setShareSchema(event.target.value),
            }),
            h('p', { className: 'dbmcp-hint' }, t('share.schemaHint')),
          ),
          shareRefresh
            ? h(
                'div',
                { className: 'dbmcp-hint dbmcp-share-refresh' },
                h(
                  'p',
                  null,
                  fmt(t('share.refreshChecked'), {
                    n: (shareRefresh.checked || []).length,
                    names: (shareRefresh.checked || []).join(', '),
                  }),
                ),
                (shareRefresh.missing || []).length
                  ? h(
                      'p',
                      { className: 'dbmcp-share-missing' },
                      fmt(t('share.refreshMissing'), {
                        n: shareRefresh.missing.length,
                        names: shareRefresh.missing.join(', '),
                      }),
                    )
                  : null,
                (shareRefresh.notChecked || []).length
                  ? h(
                      'div',
                      { className: 'dbmcp-share-skipped' },
                      h(
                        'p',
                        null,
                        fmt(t('share.refreshNotChecked'), {
                          n: shareRefresh.notChecked.length,
                          names: shareRefresh.notChecked.join(', '),
                        }),
                      ),
                      // One line per table that was not read, with the reason it
                      // was not: "budget" and "connection" mean different things
                      // to the person deciding whether to click refresh again.
                      h(
                        'ul',
                        { className: 'dbmcp-share-reasons' },
                        shareRefresh.notChecked.map((name) =>
                          h('li', { key: `unread-${name}` }, `${name}${refreshReason(name)}`),
                        ),
                      ),
                    )
                  : null,
                shareRefresh.schema
                  ? h('p', null, fmt(t('share.schemaUsed'), { schema: shareRefresh.schema }))
                  : null,
                shareRefresh.timing && shareRefresh.timing.count
                  ? h(
                      'p',
                      null,
                      fmt(t('share.refreshTiming'), {
                        p50: shareRefresh.timing.p50,
                        p95: shareRefresh.timing.p95,
                        max: shareRefresh.timing.max,
                      }),
                    )
                  : null,
                shareRefresh.limits
                  ? h(
                      'p',
                      { className: 'dbmcp-hint' },
                      fmt(t('share.refreshLimits'), {
                        perTable: shareRefresh.limits.perTableMs,
                        total: shareRefresh.limits.totalMs,
                      }),
                    )
                  : null,
              )
            : null,
          h(
            'label',
            { className: 'dbmcp-cell' },
            h('span', { className: 'dbmcp-label' }, t('share.importLabel')),
            h(
              'div',
              { className: 'dbmcp-inline' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small',
                  disabled: shareBusy,
                  onClick: () => bundleFileRef.current && bundleFileRef.current.click(),
                },
                t('share.chooseFile'),
              ),
              h('input', {
                // Hidden but present: a styled button opens the picker, and the
                // browser still shows the native file dialog.
                type: 'file',
                accept: 'application/json,.json',
                ref: bundleFileRef,
                style: { display: 'none' },
                'aria-label': t('share.chooseFile'),
                onChange: (event) => {
                  const file = event.target.files && event.target.files[0]
                  void pickBundleFile(file)
                  // Re-selecting the same file must fire again.
                  event.target.value = ''
                },
              }),
              h(
                'span',
                { className: 'dbmcp-hint' },
                shareFile ? fmt(t('share.fileChosen'), { name: shareFile }) : t('share.noFile'),
              ),
            ),
          ),
          h(
            'label',
            { className: 'dbmcp-cell' },
            h('span', { className: 'dbmcp-label' }, t('share.statusMode')),
            h(
              'select',
              {
                className: 'dbmcp-select',
                value: shareRespectStatus ? 'original' : 'pending',
                'aria-label': t('share.statusMode'),
                onChange: (event) => {
                  setShareRespectStatus(event.target.value !== 'pending')
                  setSharePreview(null)
                },
              },
              h('option', { value: 'original' }, t('share.statusOriginal')),
              h('option', { value: 'pending' }, t('share.statusPendingAll')),
            ),
          ),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h(
              'button',
              { type: 'button', className: 'dbmcp-btn', disabled: shareBusy || !shareBundle, onClick: () => void previewBundle() },
              t('share.preview'),
            ),
            sharePreview
              ? h(
                  'button',
                  { type: 'button', className: 'dbmcp-btn is-primary', disabled: shareBusy, onClick: () => void importBundleForReal() },
                  t('share.confirm'),
                )
              : null,
            shareLastImport
              ? h(
                  'button',
                  { type: 'button', className: 'dbmcp-btn', disabled: shareBusy, onClick: () => void undoBundleImport() },
                  t('share.undo'),
                )
              : null,
          ),
          shareError ? h('p', { className: 'dbmcp-hint is-error' }, shareError) : null,
          shareNotice ? h('p', { className: 'dbmcp-hint' }, shareNotice) : null,
          sharePreview
            ? h(
                'div',
                { className: 'dbmcp-share-preview' },
                h(
                  'p',
                  { className: 'dbmcp-hint' },
                  h('span', { className: 'dbmcp-label' }, `${t('share.fingerprint')}: `),
                  h('code', null, plan.fingerprint || '—'),
                  ' — ',
                  plan.fingerprintMatches ? t('share.fingerprintMatch') : t('share.fingerprintMismatch'),
                ),
                plan.catalogHint
                  ? h('p', { className: 'dbmcp-hint is-warn' }, t('share.noCatalog'))
                  : h('p', { className: 'dbmcp-hint' }, catalogAgeText),
                catalogSchema
                  ? h('p', { className: 'dbmcp-hint' }, fmt(t('share.schemaUsed'), { schema: catalogSchema }))
                  : null,
                catalogUnread.length
                  ? h(
                      'p',
                      { className: 'dbmcp-hint is-warn' },
                      fmt(t('share.notCheckedTables'), {
                        n: catalogUnread.length,
                        names: catalogUnread.join(', '),
                      }),
                    )
                  : null,
                // "No catalog at all" and "the catalog is over a week old" cannot
                // both be true. When there was nothing to compare against, the
                // line above already says so, and repeating the age warning would
                // contradict it.
                catalogStale && !plan.catalogHint
                  ? h('p', { className: 'dbmcp-hint is-warn' }, t('share.staleCatalog'))
                  : null,
                downgraded.length
                  ? h(
                      'div',
                      null,
                      h('p', { className: 'dbmcp-label' }, t('share.downgraded')),
                      downgraded.map((item, index) =>
                        h(
                          'p',
                          { key: index, className: 'dbmcp-hint' },
                          `${spellColumn(item)} — ${downgradeReason[item.reason] || item.reason}`,
                          // `column_in_other_schema` names the schema that does
                          // hold the column: the answer still came from the
                          // configured schema, so the reader needs to know where
                          // to look rather than being sent somewhere else.
                          item.detail ? ` (${item.detail})` : '',
                        ),
                      ),
                    )
                  : null,
                plan.importId
                  ? h('p', { className: 'dbmcp-hint' }, h('span', { className: 'dbmcp-label' }, `${t('share.undo')}: `), h('code', null, plan.importId))
                  : null,
                conflicts.length
                  ? h(
                      'div',
                      null,
                      h('p', { className: 'dbmcp-label' }, t('share.conflicts')),
                      conflicts.map((item, index) =>
                        h('p', { key: index, className: 'dbmcp-hint' }, spellColumn(item)),
                      ),
                    )
                  : null,
                // A scene is named and a datasource keeps one per name, so an
                // arrival whose name is already taken is left alone rather than
                // written as a second copy. Saying which names were skipped is
                // what stops "0 scenes" from reading like a broken import.
                sceneConflicts.length
                  ? h(
                      'div',
                      null,
                      h('p', { className: 'dbmcp-label' }, t('share.sceneConflicts')),
                      sceneConflicts.map((item, index) =>
                        h('p', { key: index, className: 'dbmcp-hint' }, String(item.name || '—')),
                      ),
                    )
                  : null,
                stale.length
                  ? h(
                      'div',
                      null,
                      h('p', { className: 'dbmcp-label' }, t('share.stale')),
                      stale.map((item, index) => h('p', { key: index, className: 'dbmcp-hint' }, String(item))),
                    )
                  : null,
                // The counts belong to the preview as a whole, so they show even
                // when the answer was "nothing to add" — that is a number too.
                h(
                  'p',
                  { className: 'dbmcp-hint' },
                  fmt(t('share.previewDone'), { imported: plan.imported || 0, scenes: planScenes }),
                ),
              )
            : null,
        )
      }

      /* The datasource list is a sibling of the graph bundle, not another tab:
         the Share tab is where local configuration is packaged for another
         machine. Reading how many sources are here is free — /health already
         carried them in `sources`. */
      /* A source that was deleted since it was checked would turn the whole
         export into a 400 (`unknown datasource`), so the pick is filtered
         against the registry the page is showing. */
      const dsPickValid = dsPicked.filter((id) => sources.some((source) => source.id === id))
      /* The picker narrows with the same matcher the SQL page uses: name, id,
         kind and group, never the target — a hit on something the row does not
         show reads as a wrong match. */
      const dsShown = sources.filter((source) => pickMatches(source, dsQuery))
      const dsShownIds = dsShown.map((source) => source.id)
      const dsAllShownTicked = dsShownIds.length > 0 && dsShownIds.every((id) => dsPickValid.includes(id))
      const dsAnyShownTicked = dsShownIds.some((id) => dsPickValid.includes(id))
      const dsSections = sourceGroupSections(dsShown, sourceGroupNames(dsShown, []), true)
      const toggleDsPick = (id) =>
        setDsPicked((prev) =>
          prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
        )
      const toggleDsGroup = (items) => {
        const ids = items.map((item) => item.id)
        setDsPicked((prev) => {
          const allTicked = ids.length > 0 && ids.every((id) => prev.includes(id))
          return allTicked
            ? prev.filter((id) => !ids.includes(id))
            : [...prev, ...ids.filter((id) => !prev.includes(id))]
        })
      }
      const renderDatasourceShare = () =>
        h(
          Card,
          { title: t('dsshare.title'), className: 'is-share' },
          h('p', { className: 'dbmcp-hint' }, t('dsshare.hint')),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h(
              'button',
              { type: 'button', className: 'dbmcp-btn is-primary', disabled: dsBusy, onClick: () => void exportDatasourceBundle() },
              t('dsshare.export'),
            ),
            h(
              'span',
              { className: 'dbmcp-hint' },
              dsPickValid.length
                ? fmt(t('dsshare.pickCount'), { n: dsPickValid.length, total: sources.length })
                : fmt(t('dsshare.count'), { n: sources.length }),
            ),
          ),
          /* The picking list only exists while there is something to pick; an
             empty registry needs the hint below, not an empty box. */
          sources.length
            ? h(
                'div',
                { className: 'dbmcp-cell' },
                h(
                  'div',
                  { className: 'dbmcp-inline' },
                  h('span', { className: 'dbmcp-label' }, t('dsshare.pickHint')),
                  /* Tick-all means "the rows on screen": a search that narrowed
                     the list to three must not quietly tick the other twenty
                     behind it. */
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small is-plain',
                      disabled: dsBusy || dsShownIds.length === 0 || dsAllShownTicked,
                      onClick: () =>
                        setDsPicked((prev) => [...prev, ...dsShownIds.filter((id) => !prev.includes(id))]),
                    },
                    t('dsshare.pickAll'),
                  ),
                  dsAnyShownTicked
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dbmcp-btn is-small is-plain',
                          disabled: dsBusy,
                          onClick: () =>
                            setDsPicked((prev) => prev.filter((id) => !dsShownIds.includes(id))),
                        },
                        t('dsshare.pickNone'),
                      )
                    : null,
                ),
                /* The search box only earns its place once the list is long
                   enough to scroll; below that it is one more control to skip. */
                sources.length > 1
                  ? h(
                      'div',
                      { className: 'dbmcp-inline dbmcp-pick-search' },
                      h('input', {
                        className: 'dbmcp-input dbmcp-pick-find',
                        type: 'search',
                        spellCheck: false,
                        placeholder: t('dsshare.pickFind'),
                        'aria-label': t('dsshare.pickFindLabel'),
                        value: dsQuery,
                        disabled: dsBusy,
                        onChange: (event) => setDsQuery(event.target.value),
                      }),
                    )
                  : null,
                dsShown.length > 0
                  ? h(SourceGroupList, {
                      t,
                      sections: dsSections,
                      collapsed,
                      onToggleGroup: toggleFolded,
                      checkedIds: dsPickValid,
                      onToggleGroupItems: toggleDsGroup,
                      groupDisabled: dsBusy,
                      renderItem: (source) =>
                        renderItem(source, {
                          ticked: dsPickValid,
                          busy: dsBusy,
                          onToggle: toggleDsPick,
                        }),
                      listClassName: 'dbmcp-list dbmcp-pick-list dbmcp-sql-pick-list',
                      headerClassName: 'dbmcp-group-head dbmcp-pick-group-head',
                      groupTools: sourceGroupTools,
                      dragIds,
                      onDragEnd: () => setDragIds([]),
                      onDropItems: (ids, name) => void moveToGroup(ids, name),
                    })
                  : null,
                /* A search that matches nothing must say so; an empty box looks
                   like a registry that lost its sources. */
                dsShown.length === 0
                  ? h('p', { className: 'dbmcp-hint' }, t('dsshare.pickFindEmpty'))
                  : null,
              )
            : null,
          h(
            'label',
            { className: 'dbmcp-cell' },
            h('span', { className: 'dbmcp-label' }, t('dsshare.importLabel')),
            h(
              'div',
              { className: 'dbmcp-inline' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small',
                  disabled: dsBusy,
                  onClick: () => dsFileRef.current && dsFileRef.current.click(),
                },
                t('share.chooseFile'),
              ),
              h('input', {
                type: 'file',
                accept: 'application/json,.json',
                ref: dsFileRef,
                style: { display: 'none' },
                'aria-label': t('dsshare.chooseFile'),
                onChange: (event) => {
                  const file = event.target.files && event.target.files[0]
                  void pickDsFile(file)
                  event.target.value = ''
                },
              }),
              h(
                'span',
                { className: 'dbmcp-hint' },
                dsFile ? fmt(t('share.fileChosen'), { name: dsFile }) : t('share.noFile'),
              ),
            ),
          ),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h(
              'button',
              { type: 'button', className: 'dbmcp-btn', disabled: dsBusy || !dsBundle, onClick: () => void previewDsBundle() },
              t('share.preview'),
            ),
            dsPreview
              ? h(
                  'button',
                  { type: 'button', className: 'dbmcp-btn is-primary', disabled: dsBusy, onClick: () => void importDsBundle() },
                  t('share.confirm'),
                )
              : null,
          ),
          dsError ? h('p', { className: 'dbmcp-hint is-error' }, dsError) : null,
          dsNotice ? h('p', { className: 'dbmcp-hint' }, dsNotice) : null,
          dsPreview
            ? h(
                'div',
                { className: 'dbmcp-share-preview' },
                h(
                  'p',
                  { className: 'dbmcp-hint' },
                  h('span', { className: 'dbmcp-label' }, `${t('share.fingerprint')}: `),
                  h('code', null, dsPreview.fingerprint || '—'),
                  ' — ',
                  dsPreview.fingerprintMatches ? t('share.fingerprintMatch') : t('share.fingerprintMismatch'),
                ),
                h(
                  'p',
                  { className: 'dbmcp-hint' },
                  fmt(t('dsshare.previewCounts'), {
                    fresh: (dsPreview.plan && dsPreview.plan.new || []).length,
                    changed: (dsPreview.plan && dsPreview.plan.update || []).length,
                    same: (dsPreview.plan && dsPreview.plan.unchanged || []).length,
                  }),
                ),
                h(
                  'p',
                  { className: 'dbmcp-hint' },
                  dsPreview.sealed
                    ? t('dsshare.opened')
                    : (dsPreview.sources || []).some((source) => source.hasPassword)
                      ? t('dsshare.plainSecrets')
                      : t('dsshare.noVault'),
                ),
                (dsPreview.sources || []).map((source, index) =>
                  h(
                    'p',
                    { key: `${source.id}-${index}`, className: 'dbmcp-hint' },
                    `${source.name || source.id} — ${source.kind} · ${source.target || '—'}${source.hasPassword ? ` · ${t('dsshare.hasPassword')}` : source.hasSecret ? ` · ${t('dsshare.hasSecret')}` : ''}`,
                  ),
                ),
              )
            : null,
        )

      /** Which tools the agent can see at all; the Python server still serves all of them. */
      const renderTools = () =>
        h(
          Card,
          {
            title: t('tools.title'),
            aside: h(
              'span',
              { className: 'dbmcp-pill' },
              `${tools && tools.tools ? tools.tools.filter((tool) => tool.enabled !== false).length : 0} / ${tools && tools.tools ? tools.tools.length : 0}`,
            ),
            /* Reachable from the title row because it is about the card, not
               about one section: a reader who wants a short page should not have
               to find six arrows first. It appears once there are two sections
               to fold — with one, the arrow on that heading is the whole list. */
            actions:
              toolGroupIds.length > 1
                ? [
                    h(
                      'button',
                      {
                        key: 'fold',
                        type: 'button',
                        className: 'dbmcp-btn is-small is-plain',
                        title: t('tools.foldAllHint'),
                        onClick: () => setEveryToolGroupFolded(true),
                        disabled: toolGroupIds.every((id) => toolsFolded.includes(id)),
                      },
                      t('tools.foldAll'),
                    ),
                    h(
                      'button',
                      {
                        key: 'unfold',
                        type: 'button',
                        className: 'dbmcp-btn is-small is-plain',
                        title: t('tools.unfoldAllHint'),
                        onClick: () => setEveryToolGroupFolded(false),
                        disabled: toolGroupIds.every((id) => !toolsFolded.includes(id)),
                      },
                      t('tools.unfoldAll'),
                    ),
                  ]
                : null,
          },
          /* Which tools are switched off is a DSH-agent decision, made by the
             plugin before it publishes. Standalone the list is still worth
             reading — it is what the Python server offers — but there is no
             switch to flip, and /settings refuses disabledTools anyway. The row
             limits and the long-text policy below are not per-agent and stay. */
          standalone ? null : h('p', { className: 'dbmcp-hint' }, t('tools.hint')),
          standalone ? null : h('p', { className: 'dbmcp-hint is-scope' }, t('tools.dshOnly')),
          (Array.isArray(tools && tools.groups) && tools.groups.length
            ? tools.groups
            : [{ id: 'other', tools: (tools && tools.tools ? tools.tools : []).map((tool) => tool.name) }]
          ).map((group) => {
            const members = (tools && tools.tools ? tools.tools : []).filter((tool) => group.tools.includes(tool.name))
            const on = members.filter((tool) => tool.enabled !== false).length
            const folded = toolsFolded.includes(group.id)
            return h(
              'section',
              { key: group.id, className: folded ? 'dbmcp-tool-group is-folded' : 'dbmcp-tool-group' },
              h(
                'header',
                {
                  className: 'dbmcp-tool-group-head',
                  onClick: () => toggleToolGroupFolded(group.id),
                },
                h('button', {
                  type: 'button',
                  className: 'dbmcp-fold' + (folded ? '' : ' is-open'),
                  'aria-expanded': !folded,
                  'aria-label': groupLabel(group.id),
                  title: folded ? t('group.expand') : t('group.collapse'),
                  /* The header folds; this button is the same action stated
                     where a keyboard or a screen reader can find it. */
                  onClick: (event) => {
                    event.stopPropagation()
                    toggleToolGroupFolded(group.id)
                  },
                }),
                standalone
                  ? null
                  : h(Switch, {
                      checked: on > 0,
                      title: on > 0 ? t('tools.groupOffHint') : t('tools.groupOnHint'),
                      disabled: busy || members.length === 0,
                      onChange: (next) =>
                        toggleTools(
                          members.map((tool) => tool.name),
                          next,
                          groupLabel(group.id),
                        ),
                    }),
                h('h4', { className: 'dbmcp-tool-group-name' }, groupLabel(group.id)),
                h('span', { className: 'dbmcp-tool-group-count' }, `${on} / ${members.length}`),
              ),
              folded
                ? null
                : h(
                    'div',
                    { className: 'dbmcp-tools' },
                    members.map((tool) =>
                  h(
                    'div',
                    {
                      key: tool.name,
                      className: tool.enabled ? 'dbmcp-tool' : 'dbmcp-tool is-off',
                      title: tool.description || tool.name,
                      /* The whole row flips, the way the old label did. The switch
                         stops its own click, so a click either lands on exactly one
                         control or on the row. */
                      onClick: standalone
                        ? undefined
                        : () => {
                            if (!busy) void toggleTool(tool.name, tool.enabled === false)
                          },
                    },
                    standalone
                      ? null
                      : h(Switch, {
                          checked: tool.enabled !== false,
                          title: tool.enabled !== false ? t('tools.disable') : t('tools.enable'),
                          disabled: busy,
                          onChange: (next) => toggleTool(tool.name, next),
                        }),
                    h(
                      'div',
                      { className: 'dbmcp-tool-main' },
                      h('code', { className: 'dbmcp-tool-name' }, tool.full || tool.name),
                      h('span', { className: 'dbmcp-tool-desc' }, firstLine(tool.description)),
                    ),
                  ),
                ),
              ),
            )
          }),
          tools && tools.disabled && tools.disabled.length && !standalone
            ? h('p', { className: 'dbmcp-hint' }, fmt(t('tools.offCount'), { n: tools.disabled.length }))
            : null,
        )

      /* The row counts and the long-text policy are not per-tool decisions, but
         they used to hang off the two rows that carry them — one lone select
         under a list of eight switches, and a number box parked far away from
         the name it belonged to. They now share one card of their own, one
         setting per line so each can say what it does. */
      const limitRules = (() => {
        const seen = new Map()
        for (const tool of tools && tools.tools ? tools.tools : []) {
          if (tool.limit && !seen.has(tool.limit.key)) seen.set(tool.limit.key, tool.limit)
        }
        return [...seen.values()]
      })()

      const limitName = (rule) =>
        rule.key === 'sampleRows'
          ? t('render.sampleRows')
          : rule.key === 'maxRows'
            ? t('render.maxRows')
            : rule.argument

      const limitHint = (rule) =>
        rule.key === 'sampleRows'
          ? fmt(t('render.sampleRowsHint'), { max: rule.max })
          : rule.key === 'maxRows'
            ? fmt(t('render.maxRowsHint'), { max: rule.max })
            : fmt(t('tools.limitHint'), { max: rule.max })

      const renderResults = () =>
        h(
          Card,
          { title: t('render.title') },
          h(
            'div',
            { className: 'dbmcp-render-fields' },
            limitRules.map((rule) =>
              h(
                'div',
                { key: rule.key, className: 'dbmcp-render-field' },
                h(
                  'label',
                  { className: 'dbmcp-render-head' },
                  h('span', { className: 'dbmcp-render-label' }, limitName(rule)),
                  h(
                    'span',
                    { className: 'dbmcp-render-input' },
                    h('input', {
                      type: 'number',
                      className: 'dbmcp-input dbmcp-limit',
                      min: rule.min,
                      max: rule.max,
                      step: 1,
                      value: limitDraft[rule.key] !== undefined ? limitDraft[rule.key] : rule.value,
                      'aria-label': fmt(t('tools.limitLabel'), { argument: rule.argument }),
                      disabled: busy,
                      onClick: (event) => event.stopPropagation(),
                      onChange: (event) => setLimitDraft({ ...limitDraft, [rule.key]: event.target.value }),
                      onBlur: () => commitLimit(rule),
                      onKeyDown: (event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          event.currentTarget.blur()
                        }
                      },
                    }),
                    h('span', { className: 'dbmcp-limit-unit' }, t('tools.rows')),
                  ),
                ),
                h('p', { className: 'dbmcp-render-hint' }, limitHint(rule)),
              ),
            ),
            h(
              'div',
              { className: 'dbmcp-render-field' },
              h(
                'label',
                { className: 'dbmcp-render-head' },
                h('span', { className: 'dbmcp-render-label' }, t('render.text')),
                h(
                  'select',
                  {
                    className: 'dbmcp-input dbmcp-textpolicy-select',
                    value: textPolicyDraft !== undefined ? textPolicyDraft : (tools && tools.textPolicy) || 'auto',
                    disabled: busy,
                    onClick: (event) => event.stopPropagation(),
                    onChange: (event) => setTextPolicyDraft(event.target.value),
                    onBlur: () => commitTextPolicy(),
                  },
                  h('option', { value: 'auto' }, t('render.textFragment')),
                  h('option', { value: 'full' }, t('render.textFull')),
                ),
              ),
              h('p', { className: 'dbmcp-render-hint' }, t('render.textHint')),
            ),
            /* The statement deadline sits with the other per-result settings
               because it decides whether a result ever arrives at all. It used to
               be an environment variable on the server process, which nobody
               running the panel can reach — and a 12.6M-row index build needs
               more than the thirty seconds the default allows. */
            h(
              'div',
              { className: 'dbmcp-render-field' },
              h(
                'label',
                { className: 'dbmcp-render-head' },
                h('span', { className: 'dbmcp-render-label' }, t('render.timeout')),
                h(
                  'span',
                  { className: 'dbmcp-render-input' },
                  h('input', {
                    type: 'number',
                    className: 'dbmcp-input dbmcp-timeout',
                    min: 0,
                    max: STATEMENT_TIMEOUT_MAX_SECONDS,
                    step: 1,
                    value: statementTimeoutDraft !== undefined ? statementTimeoutDraft : statementTimeoutSeconds(),
                    'aria-label': t('render.timeout'),
                    disabled: busy,
                    onClick: (event) => event.stopPropagation(),
                    onChange: (event) => setStatementTimeoutDraft(event.target.value),
                    onBlur: () => commitStatementTimeout(),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') event.target.blur()
                    },
                  }),
                  h('span', { className: 'dbmcp-limit-unit' }, t('render.seconds')),
                ),
              ),
              h('p', { className: 'dbmcp-render-hint' }, t('render.timeoutHint')),
            ),
            /* How much audit history stays on disk. The log is a file, so the
               only way to keep a year of it is to keep every segment; a count is
               the one control that makes "discard old calls" a decision rather
               than a silent cap. */
            h(
              'div',
              { className: 'dbmcp-render-field' },
              h(
                'label',
                { className: 'dbmcp-render-head' },
                h('span', { className: 'dbmcp-render-label' }, t('audit.retention')),
                h(
                  'span',
                  { className: 'dbmcp-render-input' },
                  h('input', {
                    type: 'number',
                    className: 'dbmcp-input dbmcp-limit',
                    min: 0,
                    max: 200,
                    step: 1,
                    value: retentionDraft !== undefined ? retentionDraft : retentionSegments(),
                    'aria-label': t('audit.retention'),
                    disabled: busy,
                    onClick: (event) => event.stopPropagation(),
                    onChange: (event) => setRetentionDraft(event.target.value),
                    onBlur: () => commitRetentionSegments(),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') event.target.blur()
                    },
                  }),
                ),
              ),
              h(
                'p',
                { className: 'dbmcp-render-hint' },
                retentionSegments() === 0 ? t('audit.retentionForever') : t('audit.retentionHint'),
              ),
            ),
          ),
        )

      /* The cost thresholds answer one question the graph cannot: is walking this
         edge cheap? They set what counts as slow, how many measurements are kept,
         how many are needed before an edge is trusted, and how large a table has
         to be before an unindexed column means a full scan worth asking about. */
      /* The catalog refresh limits, and the two numbers that decide whether any
         tool answers at all: how long a driver waits for a server that accepts
         but never answers, and how long a failed source is left alone before it
         is tried again. A single slow table used to hold the connection until
         the engine's thirty-second statement timeout; a graph with hundreds of
         tables could run for minutes. Tables that exceed either refresh limit
         land in "not checked", which the Share page reports apart from "gone". */
      const renderCatalogLimits = () =>
        h(
          Card,
          { title: t('catalog.title') },
          h('p', { className: 'dbmcp-hint' }, t('catalog.hint')),
          h(
            'div',
            { className: 'dbmcp-render-fields' },
            CATALOG_RULES.map((rule) =>
              h(
                'div',
                { key: rule.key, className: 'dbmcp-render-field' },
                h(
                  'label',
                  { className: 'dbmcp-render-head' },
                  h('span', { className: 'dbmcp-render-label' }, catalogName(rule)),
                  h(
                    'span',
                    { className: 'dbmcp-render-input' },
                    h('input', {
                      type: 'number',
                      className: 'dbmcp-input dbmcp-limit',
                      min: rule.min,
                      max: rule.max,
                      step: 1,
                      value: catalogDraft[rule.key] !== undefined ? catalogDraft[rule.key] : catalogValues[rule.key],
                      'aria-label': catalogName(rule),
                      disabled: busy,
                      onClick: (event) => event.stopPropagation(),
                      onChange: (event) => setCatalogDraft({ ...catalogDraft, [rule.key]: event.target.value }),
                      onBlur: () => commitCatalogLimit(rule),
                      onKeyDown: (event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          event.currentTarget.blur()
                        }
                      },
                    }),
                    h('span', { className: 'dbmcp-limit-unit' }, catalogUnit(rule)),
                  ),
                ),
                h('p', { className: 'dbmcp-render-hint' }, catalogHint(rule)),
              ),
            ),
          ),
        )

      const renderCost = () =>
        h(
          Card,
          { title: t('cost.title') },
          h('p', { className: 'dbmcp-hint' }, t('cost.hint')),
          h(
            'div',
            { className: 'dbmcp-render-fields' },
            COST_RULES.map((rule) =>
              h(
                'div',
                { key: rule.key, className: 'dbmcp-render-field' },
                h(
                  'label',
                  { className: 'dbmcp-render-head' },
                  h('span', { className: 'dbmcp-render-label' }, costName(rule)),
                  h(
                    'span',
                    { className: 'dbmcp-render-input' },
                    h('input', {
                      type: 'number',
                      className: 'dbmcp-input dbmcp-limit',
                      min: rule.min,
                      max: rule.max,
                      step: 1,
                      value: costDraft[rule.key] !== undefined ? costDraft[rule.key] : costValues[rule.key],
                      'aria-label': costName(rule),
                      disabled: busy,
                      onClick: (event) => event.stopPropagation(),
                      onChange: (event) => setCostDraft({ ...costDraft, [rule.key]: event.target.value }),
                      onBlur: () => commitCost(rule),
                      onKeyDown: (event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          event.currentTarget.blur()
                        }
                      },
                    }),
                    h('span', { className: 'dbmcp-limit-unit' }, costUnit(rule)),
                  ),
                ),
                h('p', { className: 'dbmcp-render-hint' }, costHint(rule)),
              ),
            ),
          ),
        )

      /* A conversation limit has no other screen: it is set by the agent through
         MCP, so the panel is the only place it can be read or removed. It lives
         on the Sources page next to the global write switch — both answer "who
         may touch which data". The table starts expanded rather than behind a
         click: whoever opens this page is here to check or lift a limit, and a
         collapsed card just makes them hunt for it. An empty list still shows
         the card, with one line saying nothing is limited. */
      const renderScopes = () => {
        const list = (scopes && scopes.sessions) || []
        const parked = (scopes && scopes.archived) || []
        const rules = list.reduce((sum, entry) => sum + ((entry.ids || []).length), 0)
        const empty = list.length === 0 && parked.length === 0
        const sources = (entry) =>
          (entry.ids || []).length === 0
            ? h('span', { className: 'dbmcp-scope-none' }, t('scopes.allSources'))
            : h(
                'div',
                { className: 'dbmcp-scope-sources' },
                (entry.ids || []).map((id) =>
                  h('span', { className: 'dbmcp-scope-chip', key: id, title: id }, id),
                ),
              )
        const row = (entry, isParked) =>
          h(
            'tr',
            {
              className: isParked ? 'dbmcp-scope-row is-parked' : 'dbmcp-scope-row',
              key: `${isParked ? 'a' : 'l'}:${entry.session}`,
            },
            /* The full id is what the user can match against their own records,
               so it wraps in its own column rather than being shortened. */
            h(
              'td',
              { className: 'dbmcp-scope-cell' },
              h('code', { className: 'dbmcp-scope-id', title: entry.session }, entry.session || '—'),
            ),
            h(
              'td',
              { className: 'dbmcp-scope-cell' },
              entry.title
                ? h('span', { className: 'dbmcp-scope-title', title: entry.title }, entry.title)
                : h('span', { className: 'dbmcp-scope-none' }, t('scopes.noTitle')),
            ),
            h('td', { className: 'dbmcp-scope-cell' }, sources(entry)),
            h(
              'td',
              { className: 'dbmcp-scope-cell is-action' },
              isParked
                ? h('span', { className: 'dbmcp-scope-tag' }, t('scopes.parked'))
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-scope-remove',
                      title: t('scopes.remove'),
                      'aria-label': t('scopes.remove'),
                      disabled: busy,
                      onClick: () => void removeScope(entry.session),
                    },
                    '×',
                  ),
            ),
          )
        const header = h(
          'tr',
          null,
          h('th', { className: 'dbmcp-scope-th is-id', scope: 'col' }, t('scopes.columnId')),
          h('th', { className: 'dbmcp-scope-th is-title', scope: 'col' }, t('scopes.columnTitle')),
          h('th', { className: 'dbmcp-scope-th is-sources', scope: 'col' }, t('scopes.columnSources')),
          h('th', { className: 'dbmcp-scope-th is-action', scope: 'col' }, ''),
        )
        return h(
          Card,
          {
            title: t('scopes.title'),
            aside: empty ? null : String(list.length),
            actions: empty
              ? null
              : h(
                  'div',
                  { className: 'dbmcp-inline' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small',
                      disabled: busy,
                      onClick: () => setScopesOpen(!scopesOpen),
                    },
                    scopesOpen ? t('scopes.hide') : t('scopes.show'),
                  ),
                  h(
                    'button',
                    { type: 'button', className: 'dbmcp-btn is-small', disabled: busy, onClick: clearScopes },
                    t('scopes.clear'),
                  ),
                ),
          },
          h(
            'p',
            { className: 'dbmcp-hint' },
            empty ? t('scopes.empty') : fmt(t('scopes.summary'), { n: list.length, rules }),
          ),
          empty || !scopesOpen
            ? null
            : h(
                'div',
                { className: 'dbmcp-scope-box' },
                h(
                  'table',
                  { className: 'dbmcp-scope-table' },
                  h('colgroup', null,
                    h('col', { style: { width: '40%' } }),
                    h('col', { style: { width: '28%' } }),
                    h('col', { style: { width: '26%' } }),
                    h('col', { style: { width: '48px' } }),
                  ),
                  h('thead', null, header),
                  h(
                    'tbody',
                    null,
                    list.map((entry) => row(entry, false)),
                    parked.length === 0
                      ? null
                      : h(
                          'tr',
                          { className: 'dbmcp-scope-note' },
                          h(
                            'td',
                            { className: 'dbmcp-scope-cell', colSpan: 4 },
                            fmt(t('scopes.parkedHint'), { n: parked.length }),
                          ),
                        ),
                    parked.map((entry) => row(entry, true)),
                  ),
                ),
              ),
        )
      }

      /* Page A — the relation graph.
         An edge reads as a join path, not as a row of foreign-key metadata: the
         left side is where the value lives, the right side is what it points
         at. The status chip is the only thing that decides which buttons the
         row offers, because a pending edge and a trusted edge are not the same
         kind of claim. */
      const edgeStatusClass = (status) => `dbmcp-pill dbmcp-edge-chip is-${status || 'pending'}`

      const edgeStatusLabel = (status) =>
        status === 'confirmed'
          ? t('graph.statusConfirmed')
          : status === 'trusted'
            ? t('graph.statusTrusted')
            : status === 'rejected'
              ? t('graph.statusRejected')
              : status === 'stale'
                ? t('graph.statusStale')
                : t('graph.statusPending')

      const edgeSourceLabel = (source) =>
        source === 'fk'
          ? t('graph.sourceFk')
          : source === 'inferred'
            ? t('graph.sourceInferred')
            : source === 'audit_mined'
              ? t('graph.sourceMined')
              : t('graph.sourceManual')

      const edgeFanout = (edge) => {
        const value = edge.stats && edge.stats.avgFanout
        return typeof value === 'number' ? value.toFixed(1) : '—'
      }

      /** What searching this edge's target column costs, as far as we know. */
      const edgeCost = (edge) => (edge && edge.cost) || {}

      const edgeIndexLabel = (cost) =>
        cost.indexed === true ? t('graph.indexYes') : cost.indexed === false ? t('graph.indexNo') : t('graph.indexUnknown')

      const edgeMeta = (edge) => {
        const parts = [edgeSourceLabel(edge.source)]
        const confirmed = (edge.stats && edge.stats.confirmCount) || 0
        if (confirmed) parts.push(fmt(t('graph.confirmedTimes'), { n: confirmed }))
        const rejected = (edge.stats && edge.stats.rejectCount) || 0
        if (rejected) parts.push(fmt(t('graph.rejectedTimes'), { n: rejected }))
        parts.push(fmt(t('graph.fanout'), { value: edgeFanout(edge) }))
        const cost = edgeCost(edge)
        /* "index unknown" is only worth saying when it changes a judgement. In
           the general meta line an unknown index is noise, so leave it out and
           keep the label for the cost detail that actually needs it. */
        if (cost.indexed === true || cost.indexed === false) parts.push(edgeIndexLabel(cost))
        if (typeof cost.rowEstimate === 'number') parts.push(fmt(t('graph.rows'), { n: cost.rowEstimate }))
        if (typeof cost.avgMs === 'number') parts.push(fmt(t('graph.avgMs'), { ms: cost.avgMs }))
        return parts.join(' · ')
      }

      /** Where a scan read this join, as `file:line`; empty for a catalog key. */
      const edgePlaces = (edge) => {
        const places = edge && Array.isArray(edge.places) ? edge.places.filter(Boolean) : []
        if (places.length === 0) return null
        return h(
          'p',
          { className: 'dbmcp-hint dbmcp-edge-places' },
          h('span', { className: 'dbmcp-label' }, t('graph.readFrom')),
          ' ',
          places.map((place, index) =>
            h(
              'span',
              { key: place, className: 'dbmcp-edge-place' },
              index > 0 ? ', ' : '',
              h('code', null, place),
            ),
          ),
        )
      }

      /** The line under the join path: why it stopped being trusted, if it did. */
      const edgeReason = (edge) => {
        const failure = edge.stats && edge.stats.lastFailure
        if (!failure) return null
        const reason = failure.reason
          ? failure.reason === 'wrong_column'
            ? t('graph.reasonWrongColumn')
            : failure.reason === 'needs_condition'
              ? t('graph.reasonNeedsCondition')
              : failure.reason === 'not_unique'
                ? t('graph.reasonNotUnique')
                : failure.reason
          : ''
        /* `too_many` is the verdict all three reject reasons are filed under, so
           "matched too many rows (wrong column)" leads with the symptom and
           leaves the decision in brackets. The decision is the thing the reader
           made; the row count is only its evidence. */
        const line =
          failure.verdict === 'too_many'
            ? reason
              ? fmt(t('graph.verdictTooManyReason'), { reason })
              : t('graph.verdictTooMany')
            : reason
              ? fmt(t('graph.failedBecause'), {
                  verdict: failure.verdict === 'missing' ? t('graph.verdictMissing') : failure.verdict,
                  reason,
                })
              : failure.verdict === 'missing'
                ? t('graph.verdictMissing')
                : failure.verdict
        const when = failure.at ? ` ${fmt(t('graph.when'), { at: localClock(failure.at) })}` : ''
        return h('p', { className: 'dbmcp-hint dbmcp-edge-why' }, line, when)
      }

      /** The confirmation record: who moved this edge and when. */
      const edgeHistory = (edge) => {
        const history = (edge.history || []).slice(-6).reverse()
        if (history.length === 0) return h('p', { className: 'dbmcp-hint' }, t('graph.noHistory'))
        return h(
          'ul',
          { className: 'dbmcp-edge-history' },
          history.map((entry, index) =>
            h(
              'li',
              { key: `${entry.at}:${index}` },
              h('code', null, localClock(entry.at)),
              ' ',
              h('span', null, entry.action || '—'),
              entry.note ? h('span', { className: 'dbmcp-hint' }, ` — ${entry.note}`) : null,
            ),
          ),
        )
      }

      /** Inline editor for the free-form SQL predicate an edge may carry. */
      const edgeConditionEditor = (edge) => {
        const open = graphCondition === edge.id
        if (!open) return null
        const value = edge.condition || ''
        return h(
          'div',
          { className: 'dbmcp-edge-form' },
          h('p', { className: 'dbmcp-hint' }, t('graph.conditionHint')),
          h('input', {
            className: 'dbmcp-input dbmcp-mono',
            defaultValue: value,
            placeholder: t('graph.conditionPlaceholder'),
            onChange: (event) => setGraphConditionDraft(event.target.value),
          }),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h(
              'button',
              {
                type: 'button',
                className: 'dbmcp-btn is-small is-primary',
                disabled: graphBusy,
                onClick: () => {
                  void saveCondition(edge, graphConditionDraft)
                  setGraphCondition('')
                  setGraphConditionDraft('')
                },
              },
              t('graph.saveCondition'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dbmcp-btn is-small',
                onClick: () => {
                  setGraphCondition('')
                  setGraphConditionDraft('')
                },
              },
              t('graph.cancel'),
            ),
          ),
        )
      }

      /** The reject buttons, one per reason; picking one is the whole answer. */
      const edgeRejectMenu = (edge) => {
        const open = graphReason === edge.id
        if (!open) return null
        const pick = (reason) => {
          setGraphReason('')
          void sendFeedback(edge, 'too_many', reason)
        }
        return h(
          'div',
          { className: 'dbmcp-edge-form' },
          h('p', { className: 'dbmcp-hint' }, t('graph.rejectHint')),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: graphBusy, onClick: () => pick('wrong_column') }, t('graph.reasonWrongColumn')),
            h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: graphBusy, onClick: () => pick('needs_condition') }, t('graph.reasonNeedsCondition')),
            h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: graphBusy, onClick: () => pick('not_unique') }, t('graph.reasonNotUnique')),
            h('button', { type: 'button', className: 'dbmcp-btn is-small is-plain', onClick: () => setGraphReason('') }, t('graph.cancel')),
          ),
        )
      }

      /** The row actions each status offers — the state machine, made visible. */
      const edgeActions = (edge) => {
        const status = edge.status || 'pending'
        const buttons = []
        if (status === 'pending') {
          buttons.push(
            h('button', { key: 'ok', type: 'button', className: 'dbmcp-btn is-small is-primary', disabled: graphBusy, onClick: () => void sendFeedback(edge, 'ok') }, t('graph.confirm')),
            h('button', { key: 'no', type: 'button', className: 'dbmcp-btn is-small is-danger', disabled: graphBusy, onClick: () => setGraphReason(edge.id) }, t('graph.reject')),
            h('button', { key: 'when', type: 'button', className: 'dbmcp-btn is-small', disabled: graphBusy, onClick: () => { setGraphCondition(edge.id); setGraphConditionDraft(edge.condition || '') } }, t('graph.addCondition')),
          )
        } else if (status === 'stale') {
          buttons.push(
            h('button', { key: 'ok', type: 'button', className: 'dbmcp-btn is-small is-primary', disabled: graphBusy, onClick: () => void sendFeedback(edge, 'ok') }, t('graph.confirm')),
            h('button', { key: 'when', type: 'button', className: 'dbmcp-btn is-small', disabled: graphBusy, onClick: () => { setGraphCondition(edge.id); setGraphConditionDraft(edge.condition || '') } }, t('graph.addCondition')),
            h('button', { key: 'gone', type: 'button', className: 'dbmcp-btn is-small is-danger', disabled: graphBusy, onClick: () => void removeEdge(edge) }, t('graph.remove')),
          )
        } else if (status === 'rejected') {
          buttons.push(
            h('button', { key: 'ok', type: 'button', className: 'dbmcp-btn is-small', disabled: graphBusy, onClick: () => void sendFeedback(edge, 'ok') }, t('graph.reopen')),
            h('button', { key: 'gone', type: 'button', className: 'dbmcp-btn is-small is-danger', disabled: graphBusy, onClick: () => void removeEdge(edge) }, t('graph.remove')),
          )
        }
        /* A confirmed row is the answer, so it carries no verdict buttons — but a
           verdict can be given by mistake, and a badge nobody can take back is a
           trap. One correction is offered next to the record: it returns the edge
           to pending, which is where every other action lives. */
        if (status === 'confirmed' || status === 'trusted') {
          const open = graphOpen === edge.id
          buttons.push(
            h(
              'button',
              {
                key: 'record',
                type: 'button',
                className: 'dbmcp-btn is-small is-plain',
                onClick: () => setGraphOpen(open ? '' : edge.id),
              },
              open ? t('graph.hideRecord') : t('graph.record'),
            ),
            h(
              'button',
              {
                key: 'back',
                type: 'button',
                className: 'dbmcp-btn is-small is-plain',
                disabled: graphBusy,
                title: t('graph.withdrawHint'),
                onClick: () => void sendFeedback(edge, 'withdrawn'),
              },
              t('graph.withdraw'),
            ),
          )
        }
        return buttons.length === 0 ? null : h('div', { className: 'dbmcp-inline dbmcp-edge-actions' }, buttons)
      }

      const renderEdge = (edge) => {
        const status = edge.status || 'pending'
        const open = graphOpen === edge.id
        /* An opened row is also the row something jumped to, so it gets a focus ring:
           on a page with thirteen edges, the record alone does not say which one. */
        return h(
          'div',
          {
            key: edge.id,
            id: `dbmcp-edge-${edge.id}`,
            className: `dbmcp-edge is-${status}${open ? ' is-focus' : ''}`,
          },
          h(
            'div',
            { className: 'dbmcp-edge-head' },
            h(
              'code',
              { className: 'dbmcp-edge-path' },
              h('span', null, spellColumn(edge.from)),
              h('span', { className: 'dbmcp-edge-arrow' }, ' → '),
              h('span', null, spellColumn(edge.to)),
            ),
            h('span', { className: edgeStatusClass(status) }, edgeStatusLabel(status)),
          ),
          h('p', { className: 'dbmcp-hint dbmcp-edge-meta' }, edgeMeta(edge)),
          edgePlaces(edge),
          edge.condition ? h('p', { className: 'dbmcp-hint dbmcp-edge-when' }, `${t('graph.whenClause')} ${edge.condition}`) : null,
          status === 'stale' || status === 'rejected' ? edgeReason(edge) : null,
          edgeActions(edge),
          edgeRejectMenu(edge),
          edgeConditionEditor(edge),
          open ? h('div', { className: 'dbmcp-edge-record' }, h('p', { className: 'dbmcp-hint' }, t('graph.recordHint')), edgeHistory(edge)) : null,
        )
      }

      /** The form that adds a join the catalog does not declare. */
      const renderEdgeForm = () => {
        const draft = graphForm || {}
        const field = (key, label, placeholder) =>
          h(
            'label',
            { className: 'dbmcp-cell' },
            h('span', { className: 'dbmcp-label' }, label),
            h('input', {
              className: 'dbmcp-input dbmcp-mono',
              defaultValue: draft[key] || '',
              placeholder,
              onChange: (event) => setGraphForm({ ...draft, [key]: event.target.value }),
            }),
          )
        return h(
          'div',
          { className: 'dbmcp-edge-form is-new' },
          h('p', { className: 'dbmcp-hint' }, t('graph.addHint')),
          h(
            'div',
            { className: 'dbmcp-edge-grid' },
            field('from_table', t('graph.fromTable'), 'T_TRANS'),
            field('from_column', t('graph.fromColumn'), 'ORDER_ID'),
            field('to_table', t('graph.toTable'), 'T_ORDER'),
            field('to_column', t('graph.toColumn'), 'ID'),
          ),
          h(
            'label',
            { className: 'dbmcp-cell' },
            h('span', { className: 'dbmcp-label' }, t('graph.condition')),
            h('input', {
              className: 'dbmcp-input dbmcp-mono',
              defaultValue: draft.condition || '',
              placeholder: t('graph.conditionPlaceholder'),
              onChange: (event) => setGraphForm({ ...draft, condition: event.target.value }),
            }),
          ),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h('button', { type: 'button', className: 'dbmcp-btn is-small is-primary', disabled: graphBusy, onClick: () => void proposeEdge() }, t('graph.save')),
            h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setGraphForm(null) }, t('graph.cancel')),
          ),
        )
      }

      /** The scan form: a project path, a picker when the host has one, and the
       * last answer. Every join it finds arrives pending, like any other guess. */
      const renderGraph = () => {
        const list = (graph && graph.edges) || []
        const counts = (graph && graph.counts) || null
        const total = (graph && graph.total) || 0
        const pending = counts ? counts.pending : 0
        const confirmed = counts ? counts.confirmed + counts.trusted : 0
        const broken = counts ? counts.stale + counts.rejected : 0
        const filters = [
          { id: 'all', label: t('graph.filterAll'), count: total },
          { id: 'pending', label: t('graph.filterPending'), count: pending },
          { id: 'confirmed', label: t('graph.filterConfirmed'), count: confirmed },
          { id: 'broken', label: t('graph.filterBroken'), count: broken },
        ]
        const matches = (edge) => {
          if (graphFilter === 'all') return true
          if (graphFilter === 'confirmed') return edge.status === 'confirmed' || edge.status === 'trusted'
          if (graphFilter === 'broken') return edge.status === 'stale' || edge.status === 'rejected'
          return (edge.status || 'pending') === graphFilter
        }
        /* The needle reads what a reader has in hand when they go looking for one
           row: a table, a column, a condition, the file a scan found it in. */
        const needle = graphQuery.trim().toLowerCase()
        const hits = (edge) => {
          if (!needle) return true
          /* A place is a `file:line` string from a scan; keep it whole so a search
             for either half still finds the row. */
          const places = (edge.places || []).map((place) =>
            typeof place === 'string' ? place : `${(place && place.file) || ''} ${(place && place.detail) || ''}`,
          )
          return [
            spellColumn(edge.from),
            spellColumn(edge.to),
            edge.condition,
            edge.source,
            edge.id,
            edge.note,
            ...places,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(needle)
        }
        const visible = list.filter((edge) => matches(edge) && hits(edge))
        const sourcePick = sources.length
          ? h(
              'select',
              {
                className: 'dbmcp-input dbmcp-select',
                value: graphTarget,
                onChange: (event) => {
                  remember('graphSource', setGraphSource)(event.target.value)
                  /* A schema belongs to one source, so carrying it across a
                     switch would read the wrong one and look like it worked. */
                  remember('graphSchema', setGraphSchema)('')
                  setGraphSchemaChoices([])
                  setGraphOpen('')
                  setGraphCondition('')
                  setGraphReason('')
                },
              },
              sources.map((item) => h('option', { key: item.id, value: item.id }, item.name || item.id)),
            )
          : null
        const schemaPick = graphSchemaChoices.length
          ? h(
              'select',
              {
                className: 'dbmcp-input dbmcp-select dbmcp-schema-pick',
                title: t('graph.schemaPick'),
                value: graphSchema,
                onChange: (event) => remember('graphSchema', setGraphSchema)(event.target.value),
              },
              [
                h('option', { key: '', value: '' }, t('graph.schemaPick')),
                ...graphSchemaChoices.map((name) => h('option', { key: name, value: name }, name)),
              ],
            )
          : graphSchema
            ? h('span', { className: 'dbmcp-pill' }, graphSchema)
            : null
        return h(
          Card,
          {
            title: t('graph.title'),
            aside: graphBusy ? h('span', { className: 'dbmcp-pill' }, t('graph.busy')) : h('span', { className: 'dbmcp-pill' }, `${total}`),
            actions: h(
              'div',
              { className: 'dbmcp-inline' },
              h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: graphBusy || !graphTarget, onClick: () => void discoverEdges() }, t('graph.discover')),
              h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: graphBusy || !graphTarget, onClick: () => void mineEdges() }, t('graph.mine')),
              h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: graphBusy || !graphTarget, onClick: () => setGraphForm(graphForm ? null : {}) }, graphForm ? t('graph.cancel') : t('graph.add')),
            ),
          },
          h('p', { className: 'dbmcp-hint' }, t('graph.hint')),
          sources.length === 0
            ? h('p', { className: 'dbmcp-hint' }, t('graph.noSources'))
            : h(
                'div',
                { className: 'dbmcp-edge-toolbar' },
                sourcePick,
                schemaPick,
                h('div', { className: 'dbmcp-graph-search' }, h(TextInput, {
                  value: graphQuery,
                  placeholder: t('graph.searchEdges'),
                  title: t('graph.searchEdges'),
                  /* `remember` already returns the handler, so it takes the text
                     straight from the input. Calling it per keystroke built a new
                     setter and handed it the event, which threw and blanked the
                     tab on the first character typed here. */
                  onChange: remember('graphQuery', setGraphQuery),
                })),
                h(
                  'div',
                  { className: 'dbmcp-edge-filters' },
                  filters.map((filter) =>
                    h(
                      'button',
                      {
                        key: filter.id,
                        type: 'button',
                        className: graphFilter === filter.id ? 'dbmcp-filter is-on' : 'dbmcp-filter',
                        onClick: () => remember('graphFilter', setGraphFilter)(filter.id),
                      },
                      `${filter.label} ${filter.count}`,
                    ),
                  ),
                ),
              ),
          graphForm ? renderEdgeForm() : null,
          graphError ? h('p', { className: 'dbmcp-hint dbmcp-edge-error' }, graphError) : null,
          graphBusy && !graph ? h('p', { className: 'dbmcp-hint' }, t('loading')) : null,
          sources.length === 0 ? null : visible.length === 0
            ? h('p', { className: 'dbmcp-hint' }, needle ? t('graph.emptySearch') : graphFilter === 'all' ? t('graph.empty') : t('graph.emptyFiltered'))
            : h('div', { className: 'dbmcp-edges' }, visible.map(renderEdge)),
          graph && graph.truncated ? h('p', { className: 'dbmcp-hint' }, fmt(t('graph.truncated'), { n: total })) : null,
        )
      }

      /* Page C — the scenes.
         A scene is a named set of tables, so this page edits a membership list and
         nothing else. The joins a scene's members share are shown, because they are
         what makes the set useful, but they are read from the relation graph and the
         only way to change them is to go there: a scene that owned edges would make
         deleting one a loss of work nobody could see. */
      const renderScenes = () => {
        const stored = scenePicked ? sceneRows.find((scene) => scene.id === scenePicked) || null : null
        const draft = sceneEdit || null
        const links = (stored && stored.edges) || []
        const isolated = (stored && stored.isolated) || []
        /* The one cost fact a scene states without asking the database: how many of
           its joins would read a whole table. Derived server-side from edge facts
           already on disk, so opening this page runs no statement. */
        const costly = (stored && stored.costly) || []
        const members = (draft && draft.tables) || []
        const needle = sceneQuery.trim().toLowerCase()
        const catalogue = (sceneCatalog || []).filter(
          (table) =>
            tableMatches(table, needle) &&
            !members.some((item) => String(item).toLowerCase() === String(table.name || '').toLowerCase()),
        )
        /* A wide schema lists hundreds of tables; twenty chips are enough to pick from
           and the search box is right above them for the rest. */
        const CATALOG_LIMIT = 20
        const shown = catalogue.slice(0, CATALOG_LIMIT)
        const hiddenCount = catalogue.length - shown.length
        const sourcePick = sources.length
          ? h(
              'select',
              {
                className: 'dbmcp-input dbmcp-select',
                value: sceneTarget,
                onChange: (event) => {
                  remember('sceneSource', setSceneSource)(event.target.value)
                  setScenePicked('')
                  setSceneNew(false)
                  setSceneEdit(null)
                  setView({ mode: 'scenes' })
                },
              },
              sources.map((item) => h('option', { key: item.id, value: item.id }, item.name || item.id)),
            )
          : null

        const railRows = sceneRows.length === 0
          ? h('p', { className: 'dbmcp-hint' }, t('scene.listEmpty'))
          : sceneRows.map((scene) =>
              h(
                'button',
                {
                  key: scene.id,
                  type: 'button',
                  className: scenePicked === scene.id ? 'dbmcp-scene-row is-active' : 'dbmcp-scene-row',
                  'aria-label': `${scene.name} — ${fmt(t('trace.sceneTables'), { n: scene.tableCount })}`,
                  onClick: () => {
                    if (sceneDirty && !window.confirm(t('scene.dirty'))) return
                    setSceneNew(false)
                    setScenePicked(scene.id)
                    setSceneError(null)
                  },
                },
                h('span', { className: 'dbmcp-scene-name' }, scene.name),
                h('span', { className: 'dbmcp-pill' }, fmt(t('trace.sceneTables'), { n: scene.tableCount })),
              ),
            )

        const memberRows = members.length === 0
          ? h('p', { className: 'dbmcp-hint' }, t('scene.tablesEmpty'))
          : h(
              'div',
              { className: 'dbmcp-scene-members' },
              members.map((table) =>
                h(
                  'div',
                  { key: table, className: 'dbmcp-scene-member' },
                  h('code', { className: 'dbmcp-scene-member-name' }, table),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small',
                      'aria-label': `${t('scene.removeTable')}: ${table}`,
                      onClick: () => removeSceneTable(table),
                    },
                    t('scene.removeTable'),
                  ),
                ),
              ),
            )

        const picker = !sceneAddOpen
          ? null
          : h(
              'div',
              { className: 'dbmcp-scene-picker' },
              h('input', {
                className: 'dbmcp-input',
                value: sceneQuery,
                placeholder: t('scene.searchTables'),
                'aria-label': t('scene.searchTables'),
                onChange: (event) => setSceneQuery(event.target.value),
              }),
              sceneCatalogError ? h('p', { className: 'dbmcp-hint dbmcp-edge-error' }, sceneCatalogError) : null,
              /* With the catalogue unread, "no tables" is a guess — the list is
                 empty because the read failed, not because the database is bare.
                 Only the error line is shown then. */
              catalogue.length === 0 && !sceneCatalogError
                ? h('p', { className: 'dbmcp-hint' }, sceneCatalog === null ? t('loading') : t('scene.catalogEmpty'))
                : h(
                    'div',
                    { className: 'dbmcp-scene-candidates' },
                    shown.map((table) =>
                      h(
                        'button',
                        {
                          key: `${table.schema || ''}.${table.name}`,
                          type: 'button',
                          className: 'dbmcp-btn is-small',
                          'aria-label': `${t('scene.addTable')}: ${table.name}`,
                          onClick: () => addSceneTable(table.name),
                        },
                        table.schema ? `${table.schema}.${table.name}` : table.name,
                      ),
                    ),
                  ),
              hiddenCount > 0 ? h('p', { className: 'dbmcp-hint' }, fmt(t('scene.moreTables'), { n: hiddenCount })) : null,
            )

        const linkRows = links.length === 0
          ? h('p', { className: 'dbmcp-hint' }, t('scene.linksEmpty'))
          : h(
              'div',
              { className: 'dbmcp-scene-links' },
              links.map((edge) =>
                h(
                  'button',
                  {
                    key: edge.id || spellEdge(edge),
                    type: 'button',
                    className: 'dbmcp-scene-link',
                    'aria-label': spellEdge(edge),
                    onClick: () => openInGraph(edge.id, null),
                  },
                  h(
                    'code',
                    { className: 'dbmcp-edge-path' },
                    spellColumn(edge.from),
                    h('span', { className: 'dbmcp-edge-arrow' }, ' → '),
                    spellColumn(edge.to),
                  ),
                  h('span', { className: edgeStatusClass(edge.status) }, edgeStatusLabel(edge.status)),
                ),
              ),
            )

        /* Only members with nothing confirmed. The group disappears rather than
           showing an empty box: "nothing left to connect" is not worth a heading.

           Two things can leave a member here, and they ask for different work, so
           they are shown apart: a table with no confirmed join at all (the reader
           has to find one), and a table whose confirmed joins all leave the scene
           (the join exists — the other end just is not a member yet, and taking it
           in is one click). `isolated` itself stays exactly as the server derives
           it; the difference is read here from the relation graph. */
        const known = new Set(members.map((item) => foldName(item)))
        const outsideOf = (table) => {
          const folded = foldName(table)
          const edges = (sceneGraph && sceneGraph.edges) || []
          const names = []
          for (const edge of edges) {
            const status = String((edge && edge.status) || '')
            if (status !== 'confirmed' && status !== 'trusted') continue
            const from = (edge.from && edge.from.table) || ''
            const to = (edge.to && edge.to.table) || ''
            if (foldName(from) === folded && !known.has(foldName(to)) && to) names.push(String(to))
            if (foldName(to) === folded && !known.has(foldName(from)) && from) names.push(String(from))
          }
          const seen = new Set()
          return names.filter((name) => {
            const key = foldName(name)
            if (seen.has(key)) return false
            seen.add(key)
            return true
          })
        }
        /* The candidates for one member: its own columns against every other
           member's. The panel reads columns, never rows, and only ever shows the
           first few — a wall of suggestions is another way of saying nothing. */
        const candidatesFor = (table) => {
          const own = sceneColumns[table]
          if (!own || own.length === 0) return []
          const others = members
            .filter((item) => foldName(item) !== foldName(table))
            .map((item) => ({ table: item, columns: sceneColumns[item] || [] }))
            .filter((item) => item.columns.length > 0)
          return linkCandidates(own, others).map((item) => ({ ...item, fromTable: table }))
        }
        const isolatedBlock = isolated.length === 0
          ? null
          : h(
              'div',
              { className: 'dbmcp-scene-block' },
              h('p', { className: 'dbmcp-label' }, t('scene.isolatedTitle')),
              h('p', { className: 'dbmcp-hint' }, t('scene.isolatedHint')),
              h(
                'div',
                { className: 'dbmcp-scene-members' },
                isolated.map((table) => {
                  const outside = outsideOf(table)
                  const open = foldName(sceneLinkFor) === foldName(table)
                  const candidates = open ? candidatesFor(table) : []
                  const loading = open && !sceneColumns[table]
                  return h(
                    'div',
                    { key: table, className: 'dbmcp-scene-member is-block' },
                    h(
                      'div',
                      { className: 'dbmcp-scene-member-head' },
                      h('code', { className: 'dbmcp-scene-member-name' }, table),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dbmcp-btn is-small',
                          'aria-label': `${t('scene.addLink')}: ${table}`,
                          'aria-expanded': open ? 'true' : 'false',
                          onClick: () => {
                            const next = open ? '' : table
                            setSceneLinkFor(next)
                            if (next) {
                              void loadSceneColumns(next)
                              for (const item of members) if (foldName(item) !== foldName(table)) void loadSceneColumns(item)
                            }
                          },
                        },
                        open ? t('scene.cancel') : t('scene.addLink'),
                      ),
                    ),
                    h(
                      'p',
                      { className: 'dbmcp-hint' },
                      outside.length === 0
                        ? t('scene.noJoinAtAll')
                        : `${t('scene.joinsOutside')} ${outside.slice(0, 3).join('、')}${outside.length > 3 ? '…' : ''}`,
                    ),
                    outside.length === 0
                      ? null
                      : h(
                          'div',
                          { className: 'dbmcp-scene-adopt' },
                          outside.slice(0, 3).map((name) =>
                            h(
                              'button',
                              {
                                key: name,
                                type: 'button',
                                className: 'dbmcp-btn is-small',
                                disabled: sceneBusy,
                                'aria-label': `${fmt(t('scene.adopt'), { n: name })}`,
                                onClick: () => void adoptIntoScene(name),
                              },
                              fmt(t('scene.adopt'), { n: name }),
                            ),
                          ),
                        ),
                    loading ? h('p', { className: 'dbmcp-hint' }, t('loading')) : null,
                    open && !loading && candidates.length === 0
                      ? h(
                          'div',
                          { className: 'dbmcp-scene-adopt' },
                          h('p', { className: 'dbmcp-hint' }, t('scene.noCandidate')),
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'dbmcp-btn is-small',
                              'aria-label': `${t('scene.addLink')}: ${table}`,
                              onClick: () => addLinkFor(table),
                            },
                            t('scene.addLink'),
                          ),
                        )
                      : null,
                    candidates.length === 0
                      ? null
                      : h(
                          'div',
                          { className: 'dbmcp-scene-candidates' },
                          candidates.map((item) =>
                            h(
                              'button',
                              {
                                key: `${item.table}.${item.column}`,
                                type: 'button',
                                className: 'dbmcp-btn is-small',
                                'aria-label': `${fmt(t('scene.useCandidate'), { n: `${item.table}.${item.column}` })}`,
                                onClick: () => addJoinFrom(item),
                              },
                              h('code', { className: 'dbmcp-scene-candidate' }, `${item.table}.${item.column}`),
                              h('span', { className: 'dbmcp-scene-why' }, t('scene.sameName')),
                            ),
                          ),
                        ),
                  )
                }),
              ),
            )

        /* A scene can be perfectly connected and still be expensive: a join into an
           unindexed big table reads that table whole. The count comes from facts
           already on the edge, so this is a label, not a query — opening the scene
           costs nothing. */
        const costlyBlock = costly.length === 0
          ? null
          : h(
              'div',
              { className: 'dbmcp-scene-block dbmcp-scene-costly' },
              h('p', { className: 'dbmcp-label' }, fmt(t('scene.costlyTitle'), { n: costly.length })),
              h('p', { className: 'dbmcp-hint' }, t('scene.costlyHint')),
              h(
                'ul',
                { className: 'dbmcp-scene-costly-list' },
                costly.slice(0, 6).map((item) =>
                  h(
                    'li',
                    { key: item.edge || `${item.table}.${item.column}` },
                    h('code', null, `${item.table}${item.column ? `.${item.column}` : ''}`),
                    typeof item.rowEstimate === 'number'
                      ? h('span', { className: 'dbmcp-hint' }, fmt(t('trace.confirmRows'), { n: item.rowEstimate }))
                      : null,
                    item.reason ? h('span', { className: 'dbmcp-hint dbmcp-edge-why' }, item.reason) : null,
                  ),
                ),
              ),
            )

        /* Business keys. Each key names one real-world identifier and lists the
           column that carries it in each table that has it — those column names
           need not match, which is the whole point: `order_item.sku` and
           `stock_move.sku` join by a value, not by a declared edge. A key marked
           as the input is the one the value on the Trace page is typed into. */
        const aliasKeys = Object.keys(draft && draft.aliases ? draft.aliases : {})
        const stageNames = ((draft && draft.stages) || []).map((stage) => String(stage.name || '')).filter(Boolean)
        const columnOptions = (key, table, value) => {
          const columns = sceneColumns[table] || []
          const current = String(value || '')
          return h(
            'select',
            {
              className: 'dbmcp-select is-small',
              value: current,
              disabled: columns.length === 0,
              onChange: (event) => setAliasColumn(key, table, event.target.value),
            },
            h('option', { value: '' }, columns.length === 0 ? t('loading') : t('scene.aliasNone')),
            columns.map((column) =>
              h('option', { key: column.name, value: column.name }, column.name),
            ),
          )
        }
        const aliasColumnValue = (key, table) => {
          const entry = ((draft.aliases || {})[key] || []).find((item) => foldName(item.table) === foldName(table))
          return entry ? entry.column : ''
        }
        /* A stored column can outlive its place in the catalogue (the table was
           renamed, the member left the scene). The server marks it `stale`; the
           row says so instead of quietly pointing at a column nobody has. */
        const aliasStale = (key) => ((draft.aliases || {})[key] || []).some((item) => item.stale)
        const aliasBlock = h(
          'div',
          { className: 'dbmcp-scene-block' },
          h('p', { className: 'dbmcp-label' }, t('scene.aliasTitle')),
          h('p', { className: 'dbmcp-hint' }, t('scene.aliasHint')),
          aliasKeys.length === 0
            ? h('p', { className: 'dbmcp-hint' }, t('scene.aliasEmpty'))
            : h(
                'div',
                { className: 'dbmcp-scene-aliases' },
                aliasKeys.map((key) =>
                  h(
                    'div',
                    { key, className: 'dbmcp-scene-alias' },
                    h(
                      'div',
                      { className: 'dbmcp-scene-member-head' },
                      h('input', {
                        className: 'dbmcp-input is-small',
                        defaultValue: key,
                        'aria-label': t('scene.aliasName'),
                        onBlur: (event) => {
                          const next = String(event.target.value || '').trim()
                          if (next !== key) renameAlias(key, next)
                        },
                        onKeyDown: (event) => {
                          if (event.key === 'Enter') event.target.blur()
                        },
                      }),
                      h(
                        'label',
                        { className: 'dbmcp-inline dbmcp-scene-alias-input' },
                        h('input', {
                          type: 'radio',
                          name: 'dbmcp-scene-input-alias',
                          checked: foldName(draft.inputAlias) === foldName(key),
                          onChange: () => patchScene({ inputAlias: key }),
                        }),
                        t('scene.aliasInput'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dbmcp-btn is-small',
                          'aria-label': `${t('scene.aliasRemove')}: ${key}`,
                          onClick: () => removeAlias(key),
                        },
                        t('scene.aliasRemove'),
                      ),
                    ),
                    h(
                      'div',
                      { className: 'dbmcp-scene-alias-cols' },
                      members.map((table) =>
                        h(
                          'label',
                          { key: table, className: 'dbmcp-cell' },
                          h('span', { className: 'dbmcp-label' }, fmt(t('scene.aliasColumn'), { table })),
                          columnOptions(key, table, aliasColumnValue(key, table)),
                        ),
                      ),
                    ),
                    aliasStale(key) ? h('p', { className: 'dbmcp-hint dbmcp-edge-error' }, t('scene.aliasStaleHint')) : null,
                  ),
                ),
              ),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: sceneBusy, onClick: addAlias }, t('scene.addAlias')),
          ),
        )

        /* Stages: the reading order a business question implies (order, payment,
           shipment), independent of the order a breadth-first walk happens to
           reach those tables. Weak links are keyed by a stage name, so without a
           way to declare stages a weak link could never be filled in — the
           `From stage` picker in the weak block only ever offered its own
           placeholder. Each row here is one {name, table, locate, ...}. */
        const stageRows = ((draft && draft.stages) || []).map((item, index) => ({ ...item, index }))
        const patchStage = (index, changes) => {
          const next = ((draft && draft.stages) || []).map((item, at) => (at === index ? { ...item, ...changes } : item))
          patchScene({ stages: next })
        }
        const stageNameAt = (item) => String(item.name || '').trim()
        const stageBlock = h(
          'div',
          { className: 'dbmcp-scene-block' },
          h('p', { className: 'dbmcp-label' }, t('scene.stageTitle')),
          h('p', { className: 'dbmcp-hint' }, t('scene.stageHint')),
          stageRows.length === 0
            ? h('p', { className: 'dbmcp-hint' }, t('scene.stageEmpty'))
            : h(
                'div',
                { className: 'dbmcp-scene-weak' },
                stageRows.map((item) =>
                  h(
                    'div',
                    { key: item.index, className: 'dbmcp-scene-weak-row' },
                    h('input', {
                      className: 'dbmcp-input is-small',
                      defaultValue: String(item.name || ''),
                      'aria-label': t('scene.stageName'),
                      placeholder: t('scene.stageName'),
                      onBlur: (event) => patchStage(item.index, { name: String(event.target.value || '').trim() }),
                    }),
                    h(
                      'select',
                      {
                        className: 'dbmcp-select is-small',
                        value: String(item.table || ''),
                        'aria-label': t('scene.stageTable'),
                        onChange: (event) => patchStage(item.index, { table: event.target.value }),
                      },
                      h('option', { value: '' }, t('scene.stageTable')),
                      members.map((table) => h('option', { key: table, value: table }, table)),
                    ),
                    h(
                      'select',
                      {
                        className: 'dbmcp-select is-small',
                        value: String(item.locate || 'edge'),
                        'aria-label': t('scene.stageLocate'),
                        onChange: (event) => patchStage(item.index, { locate: event.target.value }),
                      },
                      h('option', { value: 'edge' }, t('scene.stageLocateEdge')),
                      h('option', { value: 'alias' }, t('scene.stageLocateAlias')),
                      h('option', { value: 'weak' }, t('scene.stageLocateWeak')),
                    ),
                    h('input', {
                      className: 'dbmcp-input is-small',
                      defaultValue: (item.displayColumns || []).join(', '),
                      'aria-label': t('scene.stageColumns'),
                      placeholder: t('scene.stageColumns'),
                      /* The server keeps at most four and reads a comma list, so
                         the box takes the same shape rather than an array editor. */
                      onBlur: (event) =>
                        patchStage(item.index, {
                          displayColumns: String(event.target.value || '')
                            .split(',')
                            .map((piece) => piece.trim())
                            .filter(Boolean)
                            .slice(0, 4),
                        }),
                    }),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dbmcp-btn is-small',
                        'aria-label': t('scene.stageRemove'),
                        onClick: () => {
                          const next = ((draft && draft.stages) || []).filter((row, at) => at !== item.index)
                          /* A weak link points at a stage by name, and the server
                             refuses one that names a stage the scene does not have.
                             Dropping the stage drops the links that depended on it. */
                          const gone = foldName(stageNameAt(item))
                          const weakMatch = ((draft && draft.weakMatch) || []).filter(
                            (row) => !gone || foldName(row.fromStage) !== gone,
                          )
                          patchScene({ stages: next, weakMatch })
                        },
                      },
                      t('scene.stageRemove'),
                    ),
                  ),
                ),
              ),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h(
              'button',
              {
                type: 'button',
                className: 'dbmcp-btn is-small',
                disabled: sceneBusy || members.length === 0,
                onClick: () =>
                  patchScene({
                    stages: ((draft && draft.stages) || []).concat([
                      { name: '', table: members[0] || '', locate: 'edge', displayColumns: [], statusLabels: {} },
                    ]),
                  }),
              },
              t('scene.stageAdd'),
            ),
          ),
        )

        /* The preview: the only place a key is proven. It reads a few rows to
           show what the value would locate, which is why it runs on a button and
           never on every keystroke. */
        const previewRows = scenePreview && Array.isArray(scenePreview.keys) ? scenePreview.keys : []
        const zeroHits = previewRows.filter((item) => item.alias && (item.zeroHits === true || (!item.hits && !item.warning)))
        /* The preview belongs to the draft, so even a scene that has never been
           saved can try its keys — the server reads the aliases sent above. */
        const previewBlock = !draft
          ? null
          : h(
              'div',
              { className: 'dbmcp-scene-block' },
              h('p', { className: 'dbmcp-label' }, t('scene.previewTitle')),
              h(
                'div',
                { className: 'dbmcp-inline' },
                h('input', {
                  className: 'dbmcp-input',
                  value: scenePreviewValue,
                  placeholder: t('scene.previewValue'),
                  onChange: (event) => setScenePreviewValue(event.target.value),
                }),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small',
                    disabled: scenePreviewBusy || aliasKeys.length === 0,
                    onClick: () => void previewSceneAliases(),
                  },
                  scenePreviewBusy ? t('loading') : t('scene.preview'),
                ),
              ),
              scenePreviewError ? h('p', { className: 'dbmcp-hint dbmcp-edge-error' }, scenePreviewError) : null,
              previewRows.length === 0
                ? h('p', { className: 'dbmcp-hint' }, t('scene.previewEmpty'))
                : h(
                    'table',
                    { className: 'dbmcp-table dbmcp-scene-preview' },
                    h(
                      'thead',
                      null,
                      h(
                        'tr',
                        null,
                        h('th', null, t('scene.aliasName')),
                        h('th', null, t('scene.previewTable')),
                        h('th', null, t('scene.previewType')),
                        h('th', null, t('scene.previewHits')),
                        h('th', null, t('scene.previewSamples')),
                        h('th', null, t('scene.previewMs')),
                        h('th', null, t('scene.previewWarning')),
                      ),
                    ),
                    h(
                      'tbody',
                      null,
                      previewRows.map((item) =>
                        h(
                          'tr',
                          {
                            key: `${item.alias}.${item.schema || ''}.${item.table}.${item.column}`,
                            className: item.alias && (item.zeroHits === true || (!item.hits && !item.warning)) ? 'is-zero' : null,
                          },
                          h('td', null, item.alias || ''),
                          h('td', null, h('code', null, spellColumn(item))),
                          h('td', null, item.type || ''),
                          h('td', null, item.zeroHits || item.hits ? String(item.hits || 0) : '—'),
                          h('td', null, (item.samples || []).join('、')),
                          h('td', null, String(item.ms || 0)),
                          h('td', null, item.warning || ''),
                        ),
                      ),
                    ),
                  ),
              zeroHits.length === 0
                ? null
                : h(
                    'label',
                    { className: 'dbmcp-inline' },
                    h('input', {
                      type: 'checkbox',
                      checked: sceneZeroAck,
                      onChange: (event) => setSceneZeroAck(event.target.checked),
                    }),
                    t('scene.zeroAck'),
                  ),
            )

        /* Weak links are read beside the walk and never feed it: a column pair
           that often holds (same day, same hour) is evidence for a human, not a
           join the walker may follow. */
        const weakRows = ((draft && draft.weakMatch) || []).map((item, index) => ({ ...item, index }))
        const patchWeak = (index, changes) => {
          const next = ((draft && draft.weakMatch) || []).map((item, at) => (at === index ? { ...item, ...changes } : item))
          patchScene({ weakMatch: next })
        }
        const weakBlock = h(
          'div',
          { className: 'dbmcp-scene-block' },
          h('p', { className: 'dbmcp-label' }, t('scene.weakTitle')),
          h('p', { className: 'dbmcp-hint' }, t('scene.weakHint')),
          weakRows.length === 0
            ? h('p', { className: 'dbmcp-hint' }, t('scene.weakEmpty'))
            : h(
                'div',
                { className: 'dbmcp-scene-weak' },
                weakRows.map((item) =>
                  h(
                    'div',
                    { key: item.index, className: 'dbmcp-scene-weak-row' },
                    h(
                      'select',
                      {
                        className: 'dbmcp-select is-small',
                        value: String(item.fromStage || ''),
                        'aria-label': t('scene.weakFrom'),
                        onChange: (event) => patchWeak(item.index, { fromStage: event.target.value }),
                      },
                      h('option', { value: '' }, t('scene.weakFrom')),
                      stageNames.map((name) => h('option', { key: name, value: name }, name)),
                    ),
                    h('input', {
                      className: 'dbmcp-input is-small',
                      defaultValue: String(item.fromColumn || ''),
                      'aria-label': t('scene.weakColumn'),
                      placeholder: t('scene.weakColumn'),
                      onBlur: (event) => patchWeak(item.index, { fromColumn: String(event.target.value || '').trim() }),
                    }),
                    h('input', {
                      className: 'dbmcp-input is-small',
                      defaultValue: String(item.toColumn || ''),
                      'aria-label': t('scene.weakTo'),
                      placeholder: t('scene.weakTo'),
                      onBlur: (event) => patchWeak(item.index, { toColumn: String(event.target.value || '').trim() }),
                    }),
                    h(
                      'select',
                      {
                        className: 'dbmcp-select is-small',
                        value: String(item.op || 'eq'),
                        'aria-label': t('scene.weakOp'),
                        onChange: (event) => patchWeak(item.index, { op: event.target.value }),
                      },
                      h('option', { value: 'eq' }, t('scene.weakEq')),
                      h('option', { value: 'same_day' }, t('scene.weakDay')),
                      h('option', { value: 'within_minutes' }, t('scene.weakMinutes')),
                    ),
                    String(item.op || 'eq') === 'within_minutes'
                      ? h('input', {
                          className: 'dbmcp-input is-small dbmcp-scene-weak-minutes',
                          type: 'number',
                          min: '1',
                          defaultValue: String(item.minutes || 60),
                          'aria-label': t('scene.weakMinutes'),
                          onBlur: (event) =>
                            patchWeak(item.index, { minutes: Number(event.target.value) > 0 ? Number(event.target.value) : 60 }),
                        })
                      : null,
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dbmcp-btn is-small',
                        'aria-label': t('scene.weakRemove'),
                        onClick: () => {
                          patchScene({ weakMatch: ((draft && draft.weakMatch) || []).filter((row, at) => at !== item.index) })
                        },
                      },
                      t('scene.weakRemove'),
                    ),
                  ),
                ),
              ),
          h(
            'div',
            { className: 'dbmcp-inline' },
            h(
              'button',
              {
                type: 'button',
                className: 'dbmcp-btn is-small',
                disabled: sceneBusy,
                onClick: () =>
                  patchScene({
                    weakMatch: ((draft && draft.weakMatch) || []).concat([
                      { fromStage: '', fromColumn: '', toColumn: '', op: 'eq' },
                    ]),
                  }),
              },
              t('scene.addWeak'),
            ),
          ),
        )

        const deleteBlock = !draft || !draft.id
          ? null
          : !sceneDeleteAsk
            ? h(
                'div',
                { className: 'dbmcp-inline' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small is-danger',
                    disabled: sceneBusy,
                    onClick: () => setSceneDeleteAsk(true),
                  },
                  t('scene.delete'),
                ),
              )
            : h(
                'div',
                { className: 'dbmcp-scene-confirm' },
                h('p', { className: 'dbmcp-label' }, t('scene.deleteConfirm')),
                h('p', { className: 'dbmcp-hint' }, t('scene.deleteNote')),
                h(
                  'div',
                  { className: 'dbmcp-inline' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small is-danger',
                      disabled: sceneBusy,
                      onClick: () => void deleteSceneDraft(),
                    },
                    t('scene.delete'),
                  ),
                  h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setSceneDeleteAsk(false) }, t('scene.deleteCancel')),
                ),
              )

        const detail = !draft
          ? h('p', { className: 'dbmcp-hint' }, sceneRows.length === 0 ? t('scene.newHint') : t('scene.pickHint'))
          : h(
              'div',
              { className: 'dbmcp-scene-detail' },
              h(
                'div',
                { className: 'dbmcp-trace-grid' },
                h(
                  'label',
                  { className: 'dbmcp-cell' },
                  h('span', { className: 'dbmcp-label' }, t('scene.name')),
                  h('input', {
                    className: 'dbmcp-input',
                    value: draft.name,
                    placeholder: t('scene.namePlaceholder'),
                    onChange: (event) => patchScene({ name: event.target.value }),
                  }),
                ),
                h(
                  'label',
                  { className: 'dbmcp-cell' },
                  h('span', { className: 'dbmcp-label' }, t('scene.note')),
                  h('input', {
                    className: 'dbmcp-input',
                    value: draft.note,
                    placeholder: t('scene.notePlaceholder'),
                    onChange: (event) => patchScene({ note: event.target.value }),
                  }),
                ),
              ),
              h(
                'div',
                { className: 'dbmcp-inline dbmcp-scene-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small is-primary',
                    disabled: sceneBusy || (!sceneDirty && Boolean(draft.id)),
                    onClick: () => void saveSceneDraft(),
                  },
                  t('scene.save'),
                ),
                sceneDirty ? h('span', { className: 'dbmcp-pill' }, t('scene.dirty')) : null,
                deleteBlock,
              ),
              sceneError ? h('p', { className: 'dbmcp-hint dbmcp-edge-error' }, sceneError) : null,
              sceneNotice ? h('p', { className: 'dbmcp-hint' }, sceneNotice) : null,
              h(
                'div',
                { className: 'dbmcp-scene-block' },
                h('p', { className: 'dbmcp-label' }, t('scene.tablesTitle')),
                memberRows,
                h(
                  'div',
                  { className: 'dbmcp-inline' },
                  h(
                    'button',
                    { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setSceneAddOpen(!sceneAddOpen) },
                    sceneAddOpen ? t('scene.cancel') : t('scene.addTable'),
                  ),
                ),
                picker,
              ),
              draft.id
                ? h(
                    'div',
                    { className: 'dbmcp-scene-block' },
                    h('p', { className: 'dbmcp-label' }, t('scene.linksTitle')),
                    h('p', { className: 'dbmcp-hint' }, t('scene.linksHint')),
                    linkRows,
                  )
                : null,
              draft.id ? aliasBlock : null,
              previewBlock,
              stageBlock,
              draft.id ? weakBlock : null,
              draft.id ? costlyBlock : null,
              draft.id ? isolatedBlock : null,
            )

        return h(
          Card,
          {
            title: t('scene.title'),
            aside: sceneBusy ? h('span', { className: 'dbmcp-pill' }, t('graph.busy')) : h('span', { className: 'dbmcp-pill' }, String(sceneRows.length)),
            actions: h(
              'div',
              { className: 'dbmcp-inline' },
              h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: !sceneTarget, onClick: startNewScene }, t('scene.new')),
              h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: sceneBusy || !sceneTarget, onClick: () => void loadSceneRows() }, t('action.refresh')),
            ),
          },
          h('p', { className: 'dbmcp-hint' }, t('scene.hint')),
          sources.length === 0
            ? h('p', { className: 'dbmcp-hint' }, t('scene.noSources'))
            : h(
                'div',
                { className: 'dbmcp-schema-wrap' },
                h(
                  'div',
                  { className: 'dbmcp-schema' },
                  h(
                    'div',
                    { className: 'dbmcp-schema-side' },
                    sourcePick,
                    h('div', { className: 'dbmcp-scene-list' }, railRows),
                  ),
                  h('div', { className: 'dbmcp-schema-main' }, detail),
                ),
              ),
        )
      }

      /* Page B — the trace result.
         The page takes a value and nothing else that could look like a query. The
         panel now has one page that takes a written statement — the SQL page —
         and that page is where a typed statement belongs. Here the statements are
         still built server-side from the relation graph, which is what keeps the
         exception to a single page: a box that took SQL text and also decided
         which joins to follow would be a query console with the safety removed.
         What comes back is a walk, and the walk is what the reader has to judge —
         so every step carries the feedback buttons for the edge that carried it
         there.

         A walk is a shape, so it is read as one: the lanes are the depths the
         server reported, and the edge between two boxes is the join that carried
         the value there. A box opens the rows behind that step. */

      /** Which way the value travelled over this edge to reach this node. */
      const traceStepDirection = (edge, table) => {
        if (!edge || !edge.to || !table) return 'down'
        return String(edge.to.table || '').toLowerCase() === String(table).toLowerCase() ? 'up' : 'down'
      }

      /** The chip that explains how much this join is trusted.
       *
       * Inside a scene a hand-added or mined edge is a claim the scene makes, and
       * saying "confirmed" there would overstate it: the database never declared
       * that join. So the chip says what the edge actually is. */
      const traceEdgeChip = (edge, sceneOn) => {
        if (!edge) return null
        if (sceneOn && (edge.source === 'manual' || edge.source === 'audit_mined')) {
          return h('span', { className: 'dbmcp-pill dbmcp-edge-chip is-scene' }, t('trace.sceneClaim'))
        }
        return h('span', { className: edgeStatusClass(edge.status) }, edgeStatusLabel(edge.status))
      }

      /** The values the walk carried into a node, as one readable line. */
      const traceValues = (step) => {
        const binds = ((step.condition || {}).binds || []).map((item) => String(item))
        if (binds.length === 0) return '—'
        const shown = binds.length > 4 ? binds.slice(0, 4).concat('…') : binds
        return shown.join(' · ')
      }

      /** The rows behind a node, opened on demand. The column the walk bound to is
       * highlighted because that is the one the reader is checking. */
      const traceRows = (step) => {
        const sample = step.sample || {}
        const columns = sample.columns || []
        const rows = sample.rows || []
        if (columns.length === 0 || rows.length === 0) return null
        const bound = ((step.condition || {}).column || '').toLowerCase()
        return h(
          'table',
          { className: 'dbmcp-trace-table' },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              columns.map((column) =>
                h(
                  'th',
                  { key: column, className: String(column).toLowerCase() === bound ? 'is-bound' : undefined },
                  column,
                ),
              ),
            ),
          ),
          h(
            'tbody',
            null,
            rows.map((row, rowIndex) =>
              h(
                'tr',
                { key: rowIndex },
                columns.map((column, columnIndex) =>
                  h(
                    'td',
                    { key: `${column}:${columnIndex}`, className: String(column).toLowerCase() === bound ? 'is-bound' : undefined },
                    row[columnIndex] === null || row[columnIndex] === undefined ? '∅' : String(row[columnIndex]),
                  ),
                ),
              ),
            ),
          ),
        )
      }

      const toggleTraceRows = (index) => {
        /* The wrapper setter takes a value, not an updater — it also keeps the
           last answer, so it must see the finished list rather than a function. */
        setTraceFolded(
          traceFolded.includes(index) ? traceFolded.filter((item) => item !== index) : traceFolded.concat(index),
        )
      }

      /* A step that was refused or failed never read its rows. Calling that
         "0 rows" says the table was empty when the truth is we did not look. */
      const traceRowLabel = (status, rows) =>
        status === 'needs_confirm' ? t('trace.pendingRows') : status === 'error' ? t('trace.failedRows') : fmt(t('trace.rows'), { n: rows || 0 })

      /** One step, read in full: the join that carried the value there, the values
       * it was bound to, how many rows it hit and how long it took. This is what
       * sits under the graph for whichever table the reader picked, so the shape
       * and the values are one view instead of two stacked ones. */
      const traceDetailNode = (node, sceneOn) => {
        const status = node.status || 'hit'
        const edge = node.edge || null
        const slow = status === 'needs_confirm'
        const open = !traceFolded.includes(node.index)
        const rows = node.rows || 0
        const direction = node.index === 1 || !edge ? null : traceStepDirection(edge, node.table)
        return h(
          'div',
          {
            key: `n${node.index}`,
            className: `dbmcp-trace-node is-${slow ? 'pending' : status === 'empty' ? 'stale' : status === 'error' ? 'rejected' : 'confirmed'}`,
          },
          h(
            'div',
            { className: 'dbmcp-trace-node-head' },
            h(
              'span',
              { className: 'dbmcp-trace-mark' },
              node.index === 1 ? t('trace.root') : `d${node.depth}`,
            ),
            h('code', { className: 'dbmcp-trace-name' }, spellName(node.schema, node.table)),
            h('span', { className: 'dbmcp-pill' }, traceRowLabel(status, rows)),
            node.truncated ? h('span', { className: 'dbmcp-pill dbmcp-trace-cut' }, t('trace.truncated')) : null,
            slow ? h('span', { className: edgeStatusClass('pending') }, t('trace.needsConfirmChip')) : null,
            node.index === 1
              ? h(
                  'span',
                  { className: 'dbmcp-inline' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small is-plain',
                      onClick: () => {
                        /* Naming the entry from a step pre-fills the manual
                           boxes; they are remembered like typed ones. */
                        const table = node.table
                        const column = node.condition ? node.condition.column : ''
                        setTraceTable(table)
                        setTraceColumn(column)
                        writePanel({ traceTable: table, traceColumn: column })
                      },
                    },
                    t('trace.changeEntry'),
                  ),
                )
              : null,
          ),
          direction
            ? h(
                'p',
                { className: 'dbmcp-hint dbmcp-trace-edge' },
                h('span', { className: 'dbmcp-trace-arrow' }, direction === 'up' ? `↑ ${t('trace.up')}` : `↓ ${t('trace.down')}`),
                ' ',
                h(
                  'code',
                  null,
                  edge ? spellEdge(edge) : '',
                ),
                ' ',
                traceEdgeChip(edge, sceneOn),
                edge
                  ? h(
                      'span',
                      { className: 'dbmcp-inline dbmcp-trace-judge' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dbmcp-btn is-small is-plain',
                          title: t('trace.judgeOk'),
                          onClick: () => void judgeStep(edge.id, 'ok'),
                        },
                        '✓',
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dbmcp-btn is-small is-plain',
                          title: t('trace.judgeWrong'),
                          onClick: () => setTraceOpen(traceOpen === `${node.index}` ? '' : `${node.index}`),
                        },
                        '✗',
                      ),
                    )
                  : null,
              )
            : null,
          h(
            'p',
            { className: 'dbmcp-hint dbmcp-trace-values' },
            slow
              ? t('trace.needsConfirm')
              : status === 'empty'
                ? t('trace.chainBreaks')
                : status === 'error'
                  ? t('trace.stepFailed')
                  : traceValues(node),
            slow ? '' : typeof node.ms === 'number' ? ` · ${fmt(t('trace.stepMs'), { ms: node.ms })}` : '',
            slow ? '' : typeof node.fanout === 'number' ? ` · ${fmt(t('graph.fanout'), { value: node.fanout.toFixed(1) })}` : '',
          ),
          slow
            ? h(
                'div',
                { className: 'dbmcp-inline dbmcp-trace-judge' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small',
                    disabled: traceBusy,
                    onClick: () => {
                      // Approving this hop means this hop: send its edge id, so a
                      // blanket "yes" cannot be passed on to the next scan.
                      void runTrace(node.edge && node.edge.id ? [node.edge.id] : undefined)
                    },
                  },
                  t('trace.continueAnyway'),
                ),
              )
            : null,
          slow ? null : node.note ? h('p', { className: 'dbmcp-hint dbmcp-trace-note' }, node.note) : null,
          node.timedOut
            ? h('p', { className: 'dbmcp-hint dbmcp-stage-warning' }, t('trace.timedOut'))
            : null,
          slow || rows === 0
            ? null
            : h(
                'div',
                { className: 'dbmcp-inline dbmcp-trace-more' },
                h(
                  'button',
                  { type: 'button', className: 'dbmcp-btn is-small is-plain', onClick: () => toggleTraceRows(node.index) },
                  open ? t('trace.hideRows') : fmt(t('trace.showRowsN'), { n: rows }),
                ),
                traceOpen === `${node.index}`
                  ? h(
                      'span',
                      { className: 'dbmcp-inline dbmcp-trace-reasons' },
                      h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => void judgeStep(edge.id, 'too_many', 'not_unique') }, t('graph.reasonNotUnique')),
                      h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => void judgeStep(edge.id, 'too_many', 'wrong_column') }, t('graph.reasonWrongColumn')),
                      h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => void judgeStep(edge.id, 'too_many', 'needs_condition') }, t('graph.reasonNeedsCondition')),
                      h('button', { type: 'button', className: 'dbmcp-btn is-small is-plain', onClick: () => void judgeStep(edge.id, 'missing') }, t('trace.judgeMissing')),
                      h('button', { type: 'button', className: 'dbmcp-btn is-small is-danger', onClick: () => void judgeStep(edge.id, 'irrelevant') }, t('trace.judgeIrrelevant')),
                    )
                  : null,
              ),
          open ? traceRows(node) : null,
        )
      }

      /** Fold a table into the scene the reader is currently using, then re-run.
       * The scene is the only thing that decides what a walk may read, so this is
       * the one click that turns "not read" into "read". */
      const traceAddToScene = async (table) => {
        const scene = scenes.find((item) => item.id === traceScene)
        if (!scene) return
        const tables = Array.from(new Set([...(scene.tables || []), table]))
        setTraceBusy(true)
        try {
          const payload = await apiPost('/scenes/save', {
            datasource: traceTarget,
            scene_id: scene.id,
            name: scene.name,
            tables,
            note: scene.note || undefined,
          })
          if (payload && payload.ok === false) {
            const failure = payload.error || {}
            setTraceError(failureText(t, failure, 'save_scene failed'))
            return
          }
          await loadScenes()
          await runTrace()
        } catch (error) {
          const body = (error && error.payload) || {}
          setTraceError(failureText(t, body.error || body, (error && error.message) || ''))
        } finally {
          setTraceBusy(false)
        }
      }

      /** Save the walk just taken as a scene: the tables it actually read.
       *
       * A scene of the same name is updated rather than duplicated — that is
       * `save_scene`'s own rule — so the form asks before writing over it, and
       * the confirmation is part of the same control that saves. */
      const saveTraceAsScene = async (name, tables, note) => {
        const wanted = String(name || '').trim()
        if (!wanted) {
          setTraceError(t('scene.needName'))
          return
        }
        if (!tables || tables.length === 0) {
          setTraceError(t('scene.needTables'))
          return
        }
        setTraceBusy(true)
        setTraceError(null)
        try {
          const payload = await apiPost('/scenes/save', {
            datasource: traceTarget,
            name: wanted,
            /* Sent as a string even when empty: an omitted note means "leave
               the stored one alone", which is not what typing nothing means. */
            note: String(note || '').trim(),
            tables,
          })
          if (payload && payload.ok === false) {
            const failure = payload.error || {}
            setTraceError(failureText(t, failure, 'save_scene failed'))
            return
          }
          const saved = (payload && payload.scene) || null
          await loadScenes()
          if (saved && saved.id) remember('traceScene', setTraceScene)(saved.id)
          setTraceSceneDraft(null)
          setNotice({ message: fmt(t('scene.saved'), { name: wanted }), isError: false })
        } catch (error) {
          const body = (error && error.payload) || {}
          setTraceError(failureText(t, body.error || body, (error && error.message) || ''))
        } finally {
          setTraceBusy(false)
        }
      }

      /** Clicking a box in the graph asks for that step's values, which are read
       * underneath the picture — one view, not a graph next to a tree. */
      const focusTraceNode = (index) => {
        setTraceFocus(index)
        if (typeof document === 'undefined') return
        const host = document.getElementById('dbmcp-trace-detail')
        if (host && typeof host.scrollIntoView === 'function') {
          host.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }
      }

      /** Every node, depth first, so the panel can find the one the graph points at. */
      const traceAllNodes = (nodes) => {
        const out = []
        const visit = (list) => {
          list.forEach((node) => {
            out.push(node)
            if (node.children && node.children.length) visit(node.children)
          })
        }
        visit(nodes)
        return out
      }

      /**
       * The walk as a picture: one column per depth, left to right, one box per
       * table reached, and every join drawn as an edge labelled with the pair of
       * columns it compares. A join walk is a shape, so the shape is the whole
       * view; clicking a box reads that step underneath it.
       */
      const traceLanes = (nodes) => {
        const lanes = []
        const place = (list) => {
          list.forEach((node) => {
            const depth = node.depth || 0
            while (lanes.length <= depth) lanes.push([])
            lanes[depth].push(node)
            if (node.children && node.children.length) place(node.children)
          })
        }
        place(nodes)
        return lanes
      }

      /**
       * The rows inside each lane, in the order that draws no crossings.
       *
       * Every step has exactly one parent, and a parent always sits one lane to
       * the left, so two edges can only cross when their boxes sit in the opposite
       * order to the boxes they hang off. Sorting each lane once, top-down, by the
       * row its parent occupies therefore leaves nothing to cross: by the time a
       * lane is sorted the lane it hangs off is already final, and children of the
       * same parent keep the order the walk reached them in. Arrival order, which
       * is what a breadth-first walk hands us, is exactly the order that draws the
       * most crossings.
       */
      const traceOrder = (lanes) => {
        const ordered = lanes.map((lane) => lane.slice())
        for (let depth = 1; depth < ordered.length; depth += 1) {
          const above = {}
          ordered[depth - 1].forEach((node, row) => { above[node.index] = row })
          ordered[depth] = ordered[depth]
            .map((node, row) => ({ node, row, weight: above[node.parent] }))
            .sort((left, right) => {
              const a = left.weight === undefined ? left.row : left.weight
              const b = right.weight === undefined ? right.row : right.weight
              return a === b ? left.row - right.row : a - b
            })
            .map((item) => item.node)
        }
        return ordered
      }

      /* How far the picture may be magnified. 40% fits a wide walk into a card,
         250% makes a single label comfortable to read; past either end the picture
         stops being a picture. */
      const ZOOM_MIN = 0.4
      const ZOOM_MAX = 2.5
      const ZOOM_STEP = 0.2

      const traceOverview = () => {
        const nodes = (trace && trace.nodes) || []
        if (nodes.length === 0) return null
        const lanes = traceOrder(traceLanes(nodes))
        /* Nothing picked yet means the entry: the walk starts somewhere, and the
           detail under the graph should start there too. */
        const current = traceFocus || (nodes[0] && nodes[0].index) || 0
        /* One lane per depth, so the walk reads left to right: the entry on the
           left, everything it drags in further right. Each lane ends with a
           gutter that only that lane's labels use: the curve stops at the
           gutter's left edge and a short horizontal stub carries it into the
           box, so a label written above the stub has no other curve to fight
           with. Labels written into the middle of the gap, which is what we did
           first, get crossed by every sibling curve that sweeps past them. */
        const LANE_W = 340
        const ROW_H = 58
        const PAD = 18
        const HEAD = 22
        const BOX_W = 150
        const BOX_H = 40
        const GUTTER = 150
        const width = PAD * 2 + Math.max(lanes.length - 1, 0) * LANE_W + BOX_W
        let busiest = 0
        lanes.forEach((lane) => {
          if (lane.length > busiest) busiest = lane.length
        })
        const height = HEAD + PAD + Math.max(busiest, 1) * ROW_H
        const spots = {}
        lanes.forEach((lane, depth) => {
          lane.forEach((node, row) => {
            spots[node.index] = {
              depth,
              x: PAD + depth * LANE_W,
              y: HEAD + PAD + row * ROW_H,
            }
          })
        })
        const links = []
        const labels = []
        const boxes = []
        /* A parent with six children used to launch all six curves from the same
           point, which reads as one grey smear. Spreading the exits down its
           right edge keeps each join a line you can follow. */
        const fanout = {}
        lanes.forEach((lane) => {
          lane.forEach((node) => {
            if (node.parent) fanout[node.parent] = (fanout[node.parent] || 0) + 1
          })
        })
        const taken = {}
        lanes.forEach((lane) => {
          lane.forEach((node) => {
            const here = spots[node.index]
            if (!here) return
            const name = spellName(node.schema, node.table)
            const short = name.length > 20 ? `${name.slice(0, 19)}…` : name
            const status = node.status || 'hit'
            const focused = node.index === current
            const title = `${name} · ${traceRowLabel(status, node.rows || 0)}`
            boxes.push(
              h(
                'g',
                {
                  key: `ov${node.index}`,
                  className: 'dbmcp-ov-hit',
                  onClick: () => focusTraceNode(node.index),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' || event.key === ' ') focusTraceNode(node.index)
                  },
                  tabIndex: 0,
                  role: 'button',
                  'aria-label': title,
                },
                h('rect', {
                  className: `dbmcp-ov-node is-${status === 'needs_confirm' ? 'pending' : status === 'empty' ? 'stale' : status === 'error' ? 'rejected' : status}${focused ? ' is-focus' : ''}`,
                  x: here.x,
                  y: here.y,
                  width: BOX_W,
                  height: BOX_H,
                  rx: 7,
                }),
                h(
                  'text',
                  { className: 'dbmcp-ov-text', x: here.x + BOX_W / 2, y: here.y + 17, textAnchor: 'middle' },
                  short,
                ),
                h(
                  'text',
                  { className: 'dbmcp-ov-sub', x: here.x + BOX_W / 2, y: here.y + 31, textAnchor: 'middle' },
                  traceRowLabel(status, node.rows || 0),
                ),
                h('title', null, title),
              ),
            )
            const parent = node.parent ? spots[node.parent] : null
            if (!parent) return
            /* Walk the exits down the parent's right edge instead of stacking
               them at one point. */
            const order = taken[node.parent] || 0
            taken[node.parent] = order + 1
            const count = fanout[node.parent] || 1
            /* Spread the exits evenly down the box's right edge. A fixed step
               crowded every exit past the third onto the same point, which is the
               smear this is meant to avoid; dividing the box height by the number
               of exits keeps them distinct however many there are. */
            const inner = BOX_H - 8
            const offset = count > 1 ? 4 + (inner / (count - 1)) * order : BOX_H / 2
            const x1 = parent.x + BOX_W
            const y1 = parent.y + offset
            /* The curve ends in the gutter, then a straight stub enters the box:
               the label lives above the stub, and the only line in that band is
               the stub itself, so nothing can cross the text. */
            const x2 = here.x
            const y2 = here.y + BOX_H / 2
            const elbow = x2 - GUTTER
            const mid = (x1 + elbow) / 2
            links.push(
              h('path', {
                key: `ln${node.index}`,
                className: `dbmcp-ov-link is-${status === 'needs_confirm' ? 'pending' : status === 'empty' ? 'stale' : status === 'error' ? 'rejected' : 'walked'}`,
                d: `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${elbow} ${y2} L ${x2} ${y2}`,
              }),
            )
            /* The edge carries the pair of columns it compares, written in the
               gutter above its own stub. Nothing else is drawn in that band — the
               curves all stop at the gutter's left edge and only horizontal stubs
               cross it, each on its own row — so the text cannot be crossed. */
            const edge = node.edge || null
            const join = edge ? `${edge.from.column} → ${edge.to.column}` : ''
            const clipped = join.length > 24 ? `${join.slice(0, 23)}…` : join
            if (clipped) {
              labels.push(
                h(
                  'text',
                  {
                    key: `el${node.index}`,
                    className: 'dbmcp-ov-edge-label',
                    x: x2 - GUTTER + 8,
                    y: y2 - 6,
                    textAnchor: 'start',
                  },
                  clipped,
                ),
              )
            }
          })
        })
        const heads = lanes.map((lane, depth) =>
          h(
            'text',
            {
              key: `hd${depth}`,
              className: 'dbmcp-ov-head',
              x: PAD + depth * LANE_W + BOX_W / 2,
              y: 12,
              textAnchor: 'middle',
            },
            depth === 0 ? t('trace.root') : `d${depth}`,
          ),
        )
        return h(
          'div',
          { className: 'dbmcp-trace-overview' },
          h(
            'div',
            { className: 'dbmcp-trace-zoom' },
            h(
              'button',
              {
                type: 'button',
                className: 'dbmcp-btn is-small is-plain',
                disabled: traceZoom <= ZOOM_MIN,
                title: t('trace.zoomOut'),
                'aria-label': t('trace.zoomOut'),
                onClick: () => setTraceZoom(Math.max(ZOOM_MIN, Math.round((traceZoom - ZOOM_STEP) * 100) / 100)),
              },
              '−',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dbmcp-btn is-small is-plain dbmcp-trace-zoom-value',
                title: t('trace.zoomReset'),
                'aria-label': t('trace.zoomReset'),
                onClick: () => setTraceZoom(1),
              },
              `${Math.round(traceZoom * 100)}%`,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dbmcp-btn is-small is-plain',
                disabled: traceZoom >= ZOOM_MAX,
                title: t('trace.zoomIn'),
                'aria-label': t('trace.zoomIn'),
                onClick: () => setTraceZoom(Math.min(ZOOM_MAX, Math.round((traceZoom + ZOOM_STEP) * 100) / 100)),
              },
              '+',
            ),
          ),
          h(
            'div',
            { className: 'dbmcp-trace-scroll' },
            h(
              'svg',
              {
                className: 'dbmcp-ov-svg',
                viewBox: `0 0 ${width} ${height}`,
                /* The viewBox keeps the drawing; only the rendered size changes, so
                   zooming never re-lays out a lane or re-wraps a label. */
                style: { width: `${Math.round(width * traceZoom)}px`, height: `${Math.round(height * traceZoom)}px` },
                role: 'img',
                'aria-label': t('trace.overview'),
              },
              heads,
              links,
              labels,
              boxes,
            ),
          ),
        )
      }

      /* Stage reading: human words, never the internal enum. The server sends the
         raw status value plus its labels; a value without a label is shown as-is
         rather than as "ok"/"too_many". */
      const stageStatusText = (row) => {
        if (!row || row.missed) return t('stage.notFound')
        if (row.status !== undefined && row.status !== null && row.status !== '') return String(row.status)
        return ''
      }
      const fanoutLabel = (n) => {
        if (n === null || n === undefined) return ''
        return fmt(t('stage.avgRows'), { n })
      }
      /* Feedback belongs on the steps that need a decision: a pending edge, an
         abnormal fanout or an empty step. A confirmed/trusted step keeps its
         feedback behind the end-of-row "..." so the strong path reads clean. */
      const stageNeedsFeedback = (row) => {
        const flags = (row && row.feedback) || {}
        return Boolean(flags.pending || flags.abnormalFanout || flags.empty)
      }
      const renderStageRow = (row, index) => {
        const nested = Boolean(row.parent)
        const label = stageStatusText(row)
        const weak = Boolean(row.weak || row.locate === 'weak')
        /* A refused alias/weak lookup is waiting on a decision, not a miss and
           not a timeout. It keeps whatever rows a cheaper column already found,
           so it must never print "0 rows" or "not found". */
        const pending = Boolean(row.pendingConfirm)
        return h(
          'div',
          {
            key: `${row.stage}:${index}`,
            className: `dbmcp-stage-row${row.missed ? ' is-missed' : ''}${nested ? ' is-nested' : ''}${weak ? ' is-weak' : ''}${row.incomplete ? ' is-incomplete' : ''}${pending ? ' is-pending' : ''}`,
          },
          h(
            'div',
            { className: 'dbmcp-stage-main' },
            h('span', { className: 'dbmcp-stage-name' }, row.stage || row.table),
            h('span', { className: 'dbmcp-stage-locate' }, row.locate === 'alias' ? t('stage.byAlias') : row.locate === 'weak' ? t('stage.weak') : t('stage.byEdge')),
            h('span', { className: 'dbmcp-stage-count' }, row.missed || row.incomplete || pending ? '' : fmt(t('trace.rows'), { n: row.found || 0 })),
            pending ? h('span', { className: 'dbmcp-stage-status' }, t('stage.pendingConfirm')) : row.incomplete ? h('span', { className: 'dbmcp-stage-status' }, t('stage.incomplete')) : label ? h('span', { className: 'dbmcp-stage-status' }, label) : null,
            row.amount !== undefined && row.amount !== null ? h('span', { className: 'dbmcp-stage-amount' }, String(row.amount)) : null,
            row.time !== undefined && row.time !== null ? h('span', { className: 'dbmcp-stage-time' }, String(row.time)) : null,
          ),
          pending
            ? h('p', { className: 'dbmcp-hint dbmcp-stage-warning' }, t('stage.pendingHint'))
            : row.incomplete
            ? h('p', { className: 'dbmcp-hint dbmcp-stage-warning' }, row.warning || t('stage.incompleteHint'))
            : row.missed
            ? h('p', { className: 'dbmcp-hint dbmcp-stage-missed' }, t('stage.missedHint'))
            : null,
          /* A weak row says why it is only weak — the rule text the server built
             from fromStage/fromColumn/toColumn/op — and whether the value list it
             matched against was cut off at the cap. */
          weak && row.matchRule
            ? h('p', { className: 'dbmcp-hint dbmcp-stage-weakrule' }, fmt(t('stage.weakRule'), { rule: row.matchRule }))
            : null,
          weak && row.inTruncated
            ? h('p', { className: 'dbmcp-hint' }, fmt(t('stage.inTruncated'), { n: (row.inValues || []).length }))
            : null,
          /* Feedback belongs to real steps only: a missed stage, a weak row or
             a stage waiting on a scan decision has no edge to judge. */
          row.missed || row.incomplete || pending || weak
            ? null
            : stageNeedsFeedback(row)
              ? h(
                  'div',
                  { className: 'dbmcp-stage-feedback' },
                  h('span', { className: edgeStatusClass((((row.detail || {}).edge || {}).status) || 'confirmed') }, edgeStatusLabel((((row.detail || {}).edge || {}).status) || 'confirmed')),
                  (row.detail || {}).fanout ? h('span', { className: 'dbmcp-hint' }, fanoutLabel(row.detail.fanout)) : null,
                  (row.detail || {}).edge
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'dbmcp-btn is-small',
                          onClick: () => void judgeStep((row.detail.edge || {}).id, 'ok'),
                        },
                        t('trace.judgeOk'),
                      )
                    : null,
                )
              : h(
                  'details',
                  { className: 'dbmcp-stage-more' },
                  h('summary', { className: 'dbmcp-stage-morebtn' }, '⋯'),
                  (row.detail || {}).sql
                    ? h('pre', { className: 'dbmcp-stage-sql' }, String(row.detail.sql))
                    : null,
                  (row.detail || {}).values && (row.detail.values || []).length
                    ? h('p', { className: 'dbmcp-hint' }, `${t('stage.binds')}: ${(row.detail.values || []).map(String).join(', ')}`)
                    : null,
                  typeof (row.detail || {}).ms === 'number'
                    ? h('p', { className: 'dbmcp-hint' }, fmt(t('trace.stepMs'), { ms: row.detail.ms }))
                    : null,
                  (row.detail || {}).fanout ? h('p', { className: 'dbmcp-hint' }, fanoutLabel(row.detail.fanout)) : null,
                  /* All four verdicts live here too, not only on the free-walk
                     detail: a scene row is still a join somebody can judge. */
                  (row.detail || {}).edge
                    ? h(
                        'div',
                        { className: 'dbmcp-inline dbmcp-trace-reasons' },
                        h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => void judgeStep((row.detail.edge || {}).id, 'too_many', 'not_unique') }, t('graph.reasonNotUnique')),
                        h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => void judgeStep((row.detail.edge || {}).id, 'too_many', 'wrong_column') }, t('graph.reasonWrongColumn')),
                        h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => void judgeStep((row.detail.edge || {}).id, 'too_many', 'needs_condition') }, t('graph.reasonNeedsCondition')),
                        h('button', { type: 'button', className: 'dbmcp-btn is-small is-plain', onClick: () => void judgeStep((row.detail.edge || {}).id, 'missing') }, t('trace.judgeMissing')),
                        h('button', { type: 'button', className: 'dbmcp-btn is-small is-danger', onClick: () => void judgeStep((row.detail.edge || {}).id, 'irrelevant') }, t('trace.judgeIrrelevant')),
                      )
                    : null,
                ),
        )
      }
      const renderStages = (stages) => {
        const rows = (stages && stages.rows) || []
        const other = (stages && stages.other) || []
        const weak = (stages && stages.weak) || []
        return h(
          'div',
          { className: 'dbmcp-stage-view' },
          h('p', { className: 'dbmcp-hint' }, fmt(t('stage.sceneName'), { name: stages.scene || '' })),
          rows.map(renderStageRow),
          /* A weak match never walks, so it is read after the stages as a hint
             rather than inside them — with the rule it matched on, so nobody
             mistakes it for a join the walk followed. */
          weak.length > 0
            ? h(
                'div',
                { className: 'dbmcp-stage-other dbmcp-stage-weak' },
                h('p', { className: 'dbmcp-label' }, t('stage.weakTitle')),
                weak.map((row, index) => renderStageRow(row, rows.length + other.length + index)),
              )
            : null,
          other.length > 0
            ? h(
                'div',
                { className: 'dbmcp-stage-other' },
                h('p', { className: 'dbmcp-label' }, t('stage.other')),
                other.map((row, index) => renderStageRow(row, rows.length + index)),
              )
            : null,
        )
      }

      const renderTrace = () => {
        const summary = (trace && trace.summary) || null
        const steps = (trace && trace.steps) || []
        const nodes = (trace && trace.nodes) || []
        const outside = (trace && trace.outside) || []
        const pending = (trace && trace.pending) || []
        const warnings = (trace && trace.warnings) || []
        const stopped = (trace && trace.stoppedAt) || []
        const entry = (trace && trace.entry) || null
        const candidates = (entry && Array.isArray(entry.candidates)) ? entry.candidates : []
        const confirmTargets = (trace && Array.isArray(trace.confirmTargets)) ? trace.confirmTargets : []
        /* The steps this walk refused to pay for, as one list with one button.
           A trace that hits five unindexed big tables used to need five separate
           runs; here the reader ticks what they agree to and runs once. There is
           deliberately no "run all": the point of the list is that each scan is
           chosen. */
        const confirmBlock =
          confirmTargets.length > 0
            ? h(
                'div',
                { className: 'dbmcp-trace-confirm' },
                h('p', { className: 'dbmcp-label' }, t('trace.confirmTitle')),
                h('p', { className: 'dbmcp-hint' }, t('trace.confirmWhy')),
                h(
                  'ul',
                  { className: 'dbmcp-trace-confirm-list' },
                  confirmTargets.map((item, index) => {
                    const ticked = traceApproved.includes(item.edge)
                    const smallest =
                      confirmTargets
                        .filter((other) => typeof other.rowEstimate === 'number')
                        .sort((a, b) => a.rowEstimate - b.rowEstimate)[0] === item
                    return h(
                      'li',
                      { key: `confirm-${item.edge || index}`, className: 'dbmcp-trace-confirm-row' },
                      h(
                        'label',
                        { className: 'dbmcp-cell' },
                        h('input', {
                          type: 'checkbox',
                          checked: ticked,
                          disabled: traceBusy,
                          'aria-label': `${t('trace.confirmTick')}: ${spellColumn(item)}`,
                          onChange: () =>
                            setTraceApproved(
                              ticked
                                ? traceApproved.filter((id) => id !== item.edge)
                                : traceApproved.concat(item.edge),
                            ),
                        }),
                        h('code', null, spellColumn(item)),
                        h(
                          'span',
                          { className: 'dbmcp-hint' },
                          typeof item.rowEstimate === 'number'
                            ? fmt(t('trace.confirmRows'), { n: item.rowEstimate })
                            : t('trace.confirmUnknownRows'),
                        ),
                        smallest ? h('span', { className: 'dbmcp-pill' }, t('trace.confirmSmallest')) : null,
                      ),
                      item.reason ? h('span', { className: 'dbmcp-hint dbmcp-edge-why' }, item.reason) : null,
                    )
                  }),
                ),
                h(
                  'div',
                  { className: 'dbmcp-inline' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small is-primary',
                      disabled: traceBusy || traceApproved.length === 0,
                      onClick: () => void runTrace(traceApproved.slice()),
                    },
                    traceApproved.length
                      ? fmt(t('trace.confirmRun'), { n: traceApproved.length })
                      : t('trace.confirmNone'),
                  ),
                ),
              )
            : null
        const sceneOn = Boolean(traceScene)
        /* What "save as a scene" records: the tables this walk actually read.
           A table reached from two parents is still one member — but
           `sales.customer` and `archive.customer` are two, so the name saved
           carries the schema the walk read. */
        const traceSceneTables = []
        const traceSceneSeen = new Set()
        steps.forEach((step) => {
          const name = spellName(step && step.schema, step && step.table)
          const key = name.toLowerCase()
          if (!name || traceSceneSeen.has(key)) return
          traceSceneSeen.add(key)
          traceSceneTables.push(name)
        })
        /* save_scene updates a scene of the same name instead of adding a
           second one, so the form says so before the button is pressed. */
        const draftName = traceSceneDraft ? String(traceSceneDraft.name || '').trim().toLowerCase() : ''
        const draftOverwrite =
          Boolean(draftName) &&
          scenes.some((item) => String(item.name || '').trim().toLowerCase() === draftName)
        const directions = [
          { id: 'both', label: t('trace.dirBoth') },
          { id: 'down', label: t('trace.dirDown') },
          { id: 'up', label: t('trace.dirUp') },
        ]
        const sourcePick = sources.length
          ? h(
              'select',
              {
                className: 'dbmcp-input dbmcp-select',
                value: traceTarget,
                onChange: (event) => {
                  remember('traceSource', setTraceSource)(event.target.value)
                  setTraceScene('')
                  writePanel({ traceScene: '' })
                  setTrace(null)
                  setTraceError(null)
                },
              },
              sources.map((item) => h('option', { key: item.id, value: item.id }, item.name || item.id)),
            )
          : null
        const scenePick = h(
          'select',
          {
            className: 'dbmcp-input dbmcp-select',
            value: traceScene,
            onChange: (event) => remember('traceScene', setTraceScene)(event.target.value),
          },
          h('option', { value: '' }, t('trace.sceneAll')),
          scenes.map((item) =>
            h('option', { key: item.id, value: item.id }, `${item.name} · ${fmt(t('trace.sceneTables'), { n: item.tableCount })}`),
          ),
        )
        /* The scene already decides the scope, so the only other question is how
           the answer is read — and that question only exists for a scene that
           declares stages. A scene without them, or "whole graph", has one
           reading, so it gets no switch at all. */
        const chosenScene = scenes.find((item) => String(item.id) === String(traceScene)) || null
        const canReadByStage = Boolean(chosenScene && Array.isArray(chosenScene.stages) && chosenScene.stages.length > 0)
        const readByStage = canReadByStage && traceRead !== 'graph'
        const readPick = canReadByStage
          ? h(
              'div',
              { className: 'dbmcp-inline dbmcp-trace-reads' },
              h(
                'button',
                {
                  type: 'button',
                  className: `dbmcp-btn is-small${readByStage ? ' is-primary' : ''}`,
                  title: t('trace.readStageHint'),
                  onClick: () => remember('traceRead', setTraceRead)('stage'),
                },
                t('trace.readStage'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: `dbmcp-btn is-small${readByStage ? '' : ' is-primary'}`,
                  title: t('trace.readGraphHint'),
                  onClick: () => remember('traceRead', setTraceRead)('graph'),
                },
                t('trace.readGraph'),
              ),
            )
          : null
        const dirPick = h(
          'div',
          { className: 'dbmcp-inline dbmcp-trace-dirs' },
          directions.map((item) =>
            h(
              'button',
              {
                key: item.id,
                type: 'button',
                className: `dbmcp-btn is-small${traceDirection === item.id ? ' is-primary' : ''}`,
                title: item.label,
                onClick: () => remember('traceDirection', setTraceDirection)(item.id),
              },
              item.id === 'both' ? t('trace.dirBothShort') : item.id === 'up' ? '↑' : '↓',
            ),
          ),
        )
        return h(
          Card,
          { title: t('trace.title') },
          h('p', { className: 'dbmcp-hint' }, t('trace.hint')),
          sources.length === 0
            ? h('p', { className: 'dbmcp-hint' }, t('trace.noSources'))
            : h(
                'div',
                { className: 'dbmcp-trace-form' },
                scenes.length === 0
                  ? h('p', { className: 'dbmcp-hint dbmcp-edge-why' }, t('stage.noScenes'))
                  : null,
                h(
                  'label',
                  { className: 'dbmcp-cell' },
                  h('span', { className: 'dbmcp-label' }, t('trace.value')),
                  h('input', {
                    className: 'dbmcp-input dbmcp-mono',
                    value: traceValue,
                    placeholder: t('trace.valuePlaceholder'),
                    onChange: (event) => remember('traceValue', setTraceValue)(event.target.value),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') void runTrace()
                    },
                  }),
                ),
                h(
                  'div',
                  { className: 'dbmcp-trace-grid' },
                  sourcePick,
                  h(
                    'label',
                    { className: 'dbmcp-cell' },
                    h('span', { className: 'dbmcp-label' }, t('trace.scene')),
                    scenePick,
                  ),
                  h(
                    'label',
                    { className: 'dbmcp-cell' },
                    h('span', { className: 'dbmcp-label' }, t('trace.direction')),
                    dirPick,
                  ),
                  readPick
                    ? h(
                        'div',
                        { className: 'dbmcp-cell' },
                        h('span', { className: 'dbmcp-label' }, t('trace.read')),
                        readPick,
                      )
                    : null,
                ),
                h(
                  'div',
                  { className: 'dbmcp-inline' },
                  h(
                    'button',
                    { type: 'button', className: 'dbmcp-btn is-small is-primary', disabled: traceBusy || !traceTarget, onClick: () => void runTrace() },
                    traceBusy ? t('trace.running') : t('trace.run'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: `dbmcp-btn is-small${traceManual ? ' is-primary' : ' is-plain'}`,
                      onClick: () => remember('traceManual', setTraceManual)(!traceManual),
                      title: t('trace.manualEntry'),
                    },
                    t('trace.manualEntry'),
                  ),
                ),
                traceManual
                  ? h(
                      'div',
                      { className: 'dbmcp-trace-grid' },
                      h(
                        'label',
                        { className: 'dbmcp-cell' },
                        h('span', { className: 'dbmcp-label' }, t('trace.entryTable')),
                        h('input', {
                          className: 'dbmcp-input dbmcp-mono',
                          value: traceTable,
                          placeholder: t('trace.entryOptional'),
                          onChange: (event) => remember('traceTable', setTraceTable)(event.target.value),
                        }),
                      ),
                      h(
                        'label',
                        { className: 'dbmcp-cell' },
                        h('span', { className: 'dbmcp-label' }, t('trace.entryColumn')),
                        h('input', {
                          className: 'dbmcp-input dbmcp-mono',
                          value: traceColumn,
                          placeholder: t('trace.entryOptional'),
                          onChange: (event) => remember('traceColumn', setTraceColumn)(event.target.value),
                        }),
                      ),
                    )
                  : null,
              ),
          traceError ? h('p', { className: 'dbmcp-hint dbmcp-edge-error' }, traceError) : null,
          traceBusy && !trace ? h('p', { className: 'dbmcp-hint' }, t('loading')) : null,
          trace && steps.length === 0 && !(readByStage && trace.stages)
            ? h('p', { className: 'dbmcp-hint' }, t('trace.nothing'))
            : null,
          /* An alias-only scene can have no walk steps at all, yet still have a
             refused lookup waiting on a decision. Show the same approval bar in
             that case instead of hiding it behind a "steps > 0" gate. */
          trace && steps.length === 0 && confirmTargets.length > 0
            ? confirmBlock
            : null,
          trace && candidates.length > 1
            ? h(
                'div',
                { className: 'dbmcp-trace-candidates' },
                h('span', { className: 'dbmcp-hint' }, fmt(t('trace.appearsIn'), { n: candidates.length })),
                candidates.map((item, index) =>
                  h(
                    'button',
                    {
                      key: `${item.schema || ''}:${item.table}:${item.column}:${index}`,
                      type: 'button',
                      className: `dbmcp-btn is-small${item.table === (entry && entry.table) && item.column === (entry && entry.column) && (item.schema || '') === ((entry && entry.schema) || '') ? ' is-primary' : ''}`,
                      onClick: () => void runTrace(undefined, { table: item.table, column: item.column, schema: item.schema }),
                    },
                    `${spellColumn(item)}${typeof item.matches === 'number' ? ` · ${fmt(t('trace.rows'), { n: item.matches })}` : ''}`,
                    /* The engine already says why this column is a candidate
                       ("primary key", "an edge of the relation graph points
                       here", …). It was computed and thrown away, leaving the
                       reader to guess why the value turned up here. */
                    item.reason ? h('span', { className: 'dbmcp-trace-candidate-why' }, ` — ${candidateReason(t, item.reason)}`) : null,
                  ),
                ),
              )
            : null,
          trace && summary && steps.length > 0
            ? h(
                'div',
                { className: 'dbmcp-trace-summary' },
                h(
                  'p',
                  { className: 'dbmcp-hint' },
                  entry
                    ? fmt(t('trace.summary'), { table: entry.table || '—', column: entry.column || '—', tables: summary.tablesHit, ms: trace.elapsedMs })
                    : fmt(t('trace.summaryShort'), { tables: summary.tablesHit, ms: trace.elapsedMs }),
                ),
                h(
                  'p',
                  { className: 'dbmcp-hint' },
                  fmt(t('trace.counts'), {
                    steps: summary.steps,
                    rows: summary.rowsRead,
                    depth: summary.depthReached,
                  }),
                  summary.outside ? ` · ${fmt(t('trace.outsideCount'), { n: summary.outside })}` : '',
                ),
                summary.needsConfirm
                  ? h('p', { className: 'dbmcp-hint dbmcp-edge-why' }, fmt(t('trace.needsConfirmSome'), { n: summary.needsConfirm }))
                  : null,
                confirmBlock,
                h(
                  'div',
                  { className: 'dbmcp-inline dbmcp-trace-save' },
                  /* The button opens the form and then steps aside: the form carries
                     its own Cancel, and two of them read as two different actions. */
                  traceSceneDraft
                    ? null
                    : h(
                        'button',
                        {
                          type: 'button',
                          className: 'dbmcp-btn is-small',
                          disabled: traceBusy || !traceTarget,
                          'aria-label': t('scene.saveAs'),
                          onClick: () =>
                            setTraceSceneDraft({ name: String((entry && entry.table) || ''), note: '' }),
                        },
                        t('scene.saveAs'),
                      ),

                  traceSceneDraft
                    ? h(
                        'span',
                        { className: 'dbmcp-hint' },
                        fmt(t('scene.fromWalk'), { n: traceSceneTables.length }),
                      )
                    : null,
                ),
                traceSceneDraft
                  ? h(
                      'div',
                      { className: 'dbmcp-trace-scene-form' },
                      h(
                        'label',
                        { className: 'dbmcp-cell' },
                        h('span', { className: 'dbmcp-label' }, t('scene.name')),
                        h('input', {
                          className: 'dbmcp-input',
                          value: traceSceneDraft.name,
                          placeholder: t('scene.namePlaceholder'),
                          'aria-label': t('scene.name'),
                          onChange: (event) => setTraceSceneDraft({ ...traceSceneDraft, name: event.target.value }),
                        }),
                      ),
                      h(
                        'label',
                        { className: 'dbmcp-cell' },
                        h('span', { className: 'dbmcp-label' }, t('scene.note')),
                        h('input', {
                          className: 'dbmcp-input',
                          value: traceSceneDraft.note,
                          placeholder: t('scene.notePlaceholder'),
                          'aria-label': t('scene.note'),
                          onChange: (event) => setTraceSceneDraft({ ...traceSceneDraft, note: event.target.value }),
                        }),
                      ),
                      draftOverwrite
                        ? h('p', { className: 'dbmcp-hint dbmcp-edge-why' }, fmt(t('scene.overwrites'), { name: traceSceneDraft.name }))
                        : null,
                      h(
                        'div',
                        { className: 'dbmcp-inline' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dbmcp-btn is-small is-primary',
                            disabled: traceBusy,
                            'aria-label': t('scene.save'),
                            onClick: () => void saveTraceAsScene(traceSceneDraft.name, traceSceneTables, traceSceneDraft.note),
                          },
                          draftOverwrite ? t('scene.overwrite') : t('scene.save'),
                        ),
                        h(
                          'button',
                          { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setTraceSceneDraft(null) },
                          t('scene.cancel'),
                        ),
                      ),
                    )
                  : null,
              )
            : null,
          readByStage && trace && trace.stages
            ? renderStages(trace.stages)
            : null,
          !(readByStage && trace && trace.stages) && steps.length > 0
            ? traceOverview()
            : null,
          !(readByStage && trace && trace.stages) && steps.length > 0
            ? h(
                'div',
                { className: 'dbmcp-trace-detail', id: 'dbmcp-trace-detail' },
                traceDetailNode(
                  traceAllNodes(nodes).find((node) => node.index === traceFocus) || nodes[0],
                  sceneOn,
                ),
              )
            : null,
          outside.length > 0
            ? h(
                'div',
                { className: 'dbmcp-trace-aside' },
                h('p', { className: 'dbmcp-label' }, t('trace.outsideTitle')),
                h('p', { className: 'dbmcp-hint' }, t('trace.outsideNote')),
                outside.map((item, index) => {
                  /* The table is out of the scene, and on a two-schema source it
                     is one specific copy of that name — adding "customer" would
                     adopt whichever copy the catalogue happens to resolve. */
                  const name = spellName(item.schema, item.table)
                  return h(
                    'div',
                    { key: `${name}:${index}`, className: 'dbmcp-trace-outside' },
                    h('div', { className: 'dbmcp-trace-node-head' },
                      h('code', { className: 'dbmcp-trace-name' }, name),
                      h('span', { className: 'dbmcp-pill dbmcp-edge-chip is-outside' }, t('trace.outsideChip')),
                    ),
                    h('p', { className: 'dbmcp-hint' }, item.reason),
                    sceneOn
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'dbmcp-btn is-small',
                            disabled: traceBusy,
                            onClick: () => void traceAddToScene(name),
                          },
                          t('trace.addToScene'),
                        )
                      : null,
                  )
                }),
              )
            : null,
          steps.length > 0
            ? h(
                'p',
                { className: 'dbmcp-hint dbmcp-trace-legend' },
                `${t('trace.legend')} ${t('graph.statusTrusted')} / ${t('graph.statusConfirmed')} / ${t('trace.sceneClaim')} / ${t('trace.outsideChip')} — ${t('trace.legendFeedback')}`,
              )
            : null,
          stopped.length > 0
            ? h(
                'div',
                { className: 'dbmcp-trace-aside' },
                h('p', { className: 'dbmcp-label' }, t('trace.stopped')),
                stopped.map((item, index) =>
                  h('p', { key: `${item.table}:${index}`, className: 'dbmcp-hint dbmcp-edge-why' }, `${spellName(item.schema, item.table)} — ${item.reason}`),
                ),
              )
            : null,
          pending.length > 0
            ? h(
                'div',
                { className: 'dbmcp-trace-aside' },
                h('p', { className: 'dbmcp-label' }, t('trace.pendingTitle')),
                h('p', { className: 'dbmcp-hint' }, t('trace.pendingHint')),
                pending.map((item, index) => {
                  // `wouldReach` is `{table, column}` from the server, not a
                  // string: interpolating it printed “[object Object]” where the
                  // reader needed to know which table the trace would reach.
                  const reach = item.wouldReach || null
                  const reachText = reach && reach.table ? `${reach.table}.${reach.column || '—'}` : ''
                  return h(
                    'p',
                    { key: `${reachText}:${index}`, className: 'dbmcp-hint dbmcp-trace-pending' },
                    h('span', { className: edgeStatusClass('pending') }, edgeStatusLabel('pending')),
                    ' ',
                    item.edge ? `${item.edge.from.table}.${item.edge.from.column} → ${item.edge.to.table}.${item.edge.to.column}` : '',
                    reachText ? ` （→ ${reachText}）` : '',
                  )
                }),
              )
            : null,
          warnings.length > 0
            ? h(
                'div',
                { className: 'dbmcp-trace-aside' },
                h('p', { className: 'dbmcp-label' }, t('trace.warnings')),
                warnings.map((item, index) =>
                  h('p', { key: `${item.code}:${index}`, className: 'dbmcp-hint dbmcp-edge-why' }, `[${item.code}] ${failureText(t, item, '')}`),
                ),
              )
            : null,
        )
      }

      /* The SQL page, as the panel sees it.
         Everything the page draws is state from here, and the page is handed
         down as props only: `SqlPanel` is presentational, so it can be rendered
         with nothing but a dictionary and a source list, and the state that
         makes it useful lives in one place instead of being copied into it. */
      const renderSql = () => {
        const onTicked = (ids) => {
          remember('sqlTicked', setSqlTicked)(ids)
        }
        return h(SqlPanel, {
          t,
          sources,
          renderSourceRow: (source) =>
            renderItem(source, {
              ticked: sqlTicked,
              busy: sqlBusy,
              onToggle: (id) => onTicked(sqlTicked.includes(id) ? sqlTicked.filter((item) => item !== id) : sqlTicked.concat([id])),
            }),
          statement: sqlStatement,
          sqlBoxRef,
          ticked: sqlTicked,
          rows: sqlRows,
          consent: sqlConsentOn,
          busy: sqlBusy,
          result: sqlResult,
          error: sqlError,
          onChange: (text) => {
            /* Ordinary typing supersedes any offset an accept parked: the
               reader has already put the caret where they want it. */
            sqlPendingCaret.current = null
            remember('sqlStatement', setSqlStatement)(text)
            setSqlSuggestForced(false)
            setSqlSuggestDismissed(false)
          },
          onRows: remember('sqlRows', setSqlRows),
          onConsent: remember('sqlConsentOn', setSqlConsentOn),
          onTicked,
          /* The view of the answer: a sort and a search are the browser's own
             reading of rows it already holds, so they never travel. */
          sort: sqlSort,
          filter: sqlFilter,
          onSort: setSqlSort,
          onFilter: (text) => setSqlFilter(String(text)),
          foldedCards: sqlFoldedCards,
          sourceQuery: sqlSourceQuery,
          onSourceQuery: (text) => setSqlSourceQuery(String(text)),
          collapsed,
          onToggleGroup: toggleFolded,
          groupTools: sourceGroupTools,
          dragIds,
          onDragEnd: () => setDragIds([]),
          onDropItems: (ids, name) => void moveToGroup(ids, name),
          onToggleCard: (id) => {
            const key = String(id)
            setSqlFoldedCards((current) =>
              current.includes(key) ? current.filter((item) => item !== key) : current.concat([key]),
            )
          },
          onFoldAll: (folded) => {
            const answers = sqlResult && Array.isArray(sqlResult.sources) ? sqlResult.sources : []
            setSqlFoldedCards(
              folded ? answers.map((entry, index) => String(((entry.datasource || {}).id) || index)) : [],
            )
          },
          suggestItems: sqlSuggestion.items,
          suggestNotes: sqlSuggestion.notes,
          suggestOpen: sqlSuggestOpen,
          suggestIndex: sqlSuggestAt,
          onCaret: (caret) => {
            /* A caret the reader placed themselves also supersedes the accept's
               pending offset, for the same reason. */
            sqlPendingCaret.current = null
            setSqlCaret(Number(caret) || 0)
            setSqlSuggestDismissed(false)
            /* A caret move ends the Ctrl+Space override as well. Leaving it set
               meant the list came back on the next click anywhere in the box —
               after the reader had already pressed Escape to close it. */
            setSqlSuggestForced(false)
          },
          onSuggestIndex: setSqlSuggestIndex,
          onDismiss: () => setSqlSuggestDismissed(true),
          onForce: () => {
            setSqlSuggestForced(true)
            setSqlSuggestDismissed(false)
          },
          onAccept: acceptSqlSuggestion,
          onRetryColumns: retrySqlColumns,
          onRetrySource: retrySqlCatalog,
          onRun: () => {
            void runSql()
          },
        })
      }

      let body
      if (state.status === 'loading') {
        body = h('div', { className: 'dbmcp-empty' }, t('loading'))
      } else if (state.status === 'error') {
        body = h(
          'div',
          { className: 'dbmcp-error' },
          h('div', null, t('error.title')),
          h('code', null, state.error),
          h('button', { type: 'button', className: 'dbmcp-btn', onClick: load }, t('error.retry')),
        )
      } else if (view.mode === 'create') {
        body = h(Card, { title: null }, h(SourceForm, {
          t,
          standalone,
          draft: createDraftFrom(emptyDraft()),
          /* A new source is the one form a reader leaves half-typed, so its
             fields outlive the panel; the edit form always starts from the
             source the server holds. */
          persist: true,
          editing: null,
          takenIds: sources.map((item) => item.id),
          onSaved: save,
          onCancel: () => setView({ mode: 'list' }),
        }))
      } else if (view.mode === 'edit') {
        body = h(Card, {
          title: fmt(t('form.edit'), { name: view.source.name || view.source.id }),
          children: h(SourceForm, {
            t,
            standalone,
            draft: draftFromSource(view.source),
            editing: view.source,
            takenIds: sources.map((item) => item.id),
            onSaved: save,
            onCancel: () => setView({ mode: 'list' }),
          }),
        })
      } else if (view.mode === 'schema') {
        body = h(Card, { title: fmt(t('schema.title'), { name: view.source.name || view.source.id }) },
          h(
            'div',
            { className: 'dbmcp-view-bar' },
            h(
              'button',
              { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setView({ mode: 'list' }) },
              `← ${t('action.backToSources')}`,
            ),
            view.source.target ? h('span', { className: 'dbmcp-view-target' }, view.source.target) : null,
            h(IdChip, {
              t,
              id: view.source.id,
              copied: copiedChip === view.source.id,
              onCopy: copyId,
            }),
          ),
          h(SchemaView, {
            t,
            source: view.source,
            onBack: () => setView({ mode: 'list' }),
          }),
        )
      } else if (view.mode === 'import') {
        body = h(Card, { title: null }, h(ImportView, {
          t,
          existingIds: sources.map((item) => item.id),
          onImported: (payload) => {
            const count = (payload.imported || []).length
            const skippedCount = (payload.skipped || []).length
            const message =
              skippedCount > 0
                ? t('notice.importedSkipped').replace('{n}', String(count)).replace('{m}', String(skippedCount))
                : fmt(t('notice.imported'), { n: count })
            finish(message, false)
          },
          onCancel: () => setView({ mode: 'list' }),
        }))
      } else {
        body = h(
          'div',
          { className: 'dbmcp-grid is-single' },
          tab === 'list' ? renderStatus() : null,
          tab === 'list'
            ? h(
                Card,
                { title: null },
                h(
                  'header',
                  { className: 'dbmcp-list-head' },
                  h('h2', { className: 'dbmcp-card-title' }, t('tab.list')),
                  renderGroupCreate(),
                  h(WriteSwitch, {
                    t,
                    allowWrite: Boolean(settings && settings.allowWrite),
                    busy,
                    onWrite: toggleWrite,
                  }),
                  h('span', { className: 'dbmcp-list-spacer' }),
                  h(
                    'button',
                    {
                      key: 'list-fold-all',
                      type: 'button',
                      className: 'dbmcp-btn is-small is-plain',
                      title: t('list.foldAllHint'),
                      disabled: foldableGroups.length === 0 || allGroupsFolded,
                      onClick: foldAllGroups,
                    },
                    t('list.foldAll'),
                  ),
                  h(
                    'button',
                    {
                      key: 'list-unfold-all',
                      type: 'button',
                      className: 'dbmcp-btn is-small is-plain',
                      title: t('list.unfoldAllHint'),
                      disabled: collapsed.length === 0,
                      onClick: unfoldAllGroups,
                    },
                    t('list.unfoldAll'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small',
                      disabled: visibleIds.length === 0,
                      title: allVisible ? t('sources.selectNone') : fmt(t('sources.selectAll'), { n: visibleIds.length }),
                      onClick: toggleVisible,
                    },
                    allVisible ? t('sources.selectNone') : fmt(t('sources.selectAll'), { n: visibleIds.length }),
                  ),
                  h('span', { className: 'dbmcp-pill' }, t('sources.count').replace('{n}', String(sources.length))),
                  h('button', { type: 'button', className: 'dbmcp-btn is-small', disabled: busy, onClick: load }, t('action.refresh')),
                ),
                renderBulk(),
                renderList(),
              )
            : null,
          /* A scope narrows one DSH conversation to certain data sources. With no
             DSH there are no conversations, and the route behind this card
             answers 404: the card is not drawn rather than drawn empty. */
          tab !== 'list' || standalone ? null : renderScopes(),
          tab !== 'runtime'
            ? null
            : h(
            Card,
            {
              title: t('diag.title'),
              actions: h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-btn is-small',
                  disabled: busy,
                  title: t('action.restartMcpHint'),
                  onClick: restartMcp,
                },
                t('action.restartMcp'),
              ),
            },
            h(
              'div',
              { className: 'dbmcp-rows' },
              h(Row, { label: t('diag.hostApi') }, h('span', { className: 'dbmcp-dot is-ok' }), t('state.connected')),
              h(Row, { label: t('diag.node') }, (data.host && data.host.node) || '-'),
              h(Row, { label: t('diag.plugin') }, `${data.plugin.name} ${data.plugin.version}`),
              h(Row, { label: t('diag.python') }, pythonLabel(t, data.python)),
              h(Row, { label: t('diag.runtimeDir') }, (data.runtime && data.runtime.dir) || '-'),
              /* The docs ship inside the package, so they are next to the code
                 that reads them. The button opens the folder, which is what
                 someone means when they ask where the docs are. */
              h(
                Row,
                { label: t('diag.docsDir') },
                h(
                  'span',
                  { className: 'dbmcp-inline' },
                  h(
                    'span',
                    { className: 'dbmcp-hint' },
                    (data.runtime && data.runtime.docsDir) || '-',
                    data.runtime && data.runtime.docsPresent === false ? ` · ${t('diag.docsMissing')}` : '',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small',
                      disabled: !(data.runtime && data.runtime.docsDir),
                      title: t('diag.docsHint'),
                      onClick: () => void revealFolder('docs'),
                    },
                    t('action.openFolder'),
                  ),
                ),
              ),
              h(
                Row,
                { label: t('diag.registry') },
                data.runtime && data.runtime.registryError
                  ? `${data.runtime.registryFile} — ${data.runtime.registryError}`
                  : (data.runtime && data.runtime.registryFile) || '-',
              ),
              h(Row, { label: t('diag.sources') }, String(sources.length)),
              h(
                Row,
                { label: t('diag.mcp') },
                `${data.mcp.serverName} · ${
                  data.mcp.wired
                    ? t('diag.mcpLive').replace('{count}', String((data.mcp.tools || []).length))
                    : data.mcp.phase === 'failed'
                      ? `${t('diag.mcpFailed')} ${data.mcp.error || ''}`.trim()
                      : t('diag.mcpPending')
                }`,
              ),
              h(
                Row,
                { label: t('diag.venv') },
                env && env.venvPython ? env.venvPython : h('span', { className: 'dbmcp-hint' }, t('diag.venvMissing')),
              ),
              h(
                Row,
                { label: t('diag.packages') },
                h(
                  'span',
                  { className: 'dbmcp-inline' },
                  h('span', { className: 'dbmcp-hint' }, (env && env.packages) || '—'),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small',
                      disabled: installing,
                      title: t('diag.venvHint'),
                      onClick: installDeps,
                    },
                    installing ? t('action.installing') : t('action.installDeps'),
                  ),
                ),
              ),
              data.mcp && data.mcp.phase === 'failed' && /tools`? service/.test(String(data.mcp.error || ''))
                ? h(Row, { label: t('diag.tip') }, h('span', { className: 'dbmcp-hint' }, t('diag.restartNeeded')))
                : null,
              /* An install writes a line every few seconds for a minute or
                 more. The reply that says "failed" or "done" cannot exist
                 until it is over, so the lines are read from the host while it
                 runs — otherwise the button looks stuck and the only way to
                 learn the reason is to run the command by hand. */
              installing || setupLog.length > 0
                ? h(
                    Row,
                    { label: t('diag.setupLog') },
                    h(
                      'pre',
                      { className: 'dbmcp-setup-log' },
                      setupLog.length > 0
                        ? setupLog.slice(-SETUP_LOG_VIEW).join('\n')
                        : t('diag.setupStarting'),
                    ),
                  )
                : null,
              h(
                Row,
                { label: t('diag.catalog') },
                catalogHealth && catalogHealth.failures
                  ? h(
                      'span',
                      { className: 'dbmcp-hint' },
                      `${fmt(t('diag.catalogFailures'), { n: catalogHealth.failures })}`,
                      catalogHealth.lastFailure
                        ? ` · ${t('diag.catalogLastFailure')} ${catalogHealth.lastFailure}`
                        : ` · ${t('diag.catalogOk')}`,
                    )
                  : h('span', { className: 'dbmcp-hint' }, t('diag.catalogOk')),
              ),
              catalogHealth && catalogHealth.lastFailure
                ? h(Row, { label: t('diag.tip') }, h('span', { className: 'dbmcp-hint' }, t('diag.catalogWhy')))
                : null,
              /* An abandoned attempt is not an error: the caller was told the
                 connection did not answer and moved on. It is still worth
                 showing, because one is noise and a number that keeps growing
                 is the signature of a datasource that drops connections. */
              h(
                Row,
                { label: t('diag.connects') },
                h(
                  'span',
                  {
                    className: connectHealth && connectHealth.unfinished ? 'dbmcp-hint is-warn' : 'dbmcp-hint',
                    title: t('diag.connectsHint'),
                  },
                  connectHealth && (connectHealth.unfinished || connectHealth.abandoned)
                    ? fmt(t('diag.connectsSome'), {
                        n: connectHealth.unfinished,
                        total: connectHealth.abandoned,
                      })
                    : t('diag.connectsNone'),
                ),
              ),
              h(Row, { label: t('diag.uptime') }, formatUptime(data.host && data.host.uptimeMs)),
            ),
          ),
          tab !== 'graph' ? null : renderGraph(),
          tab !== 'graph' ? null : renderCost(),
          tab !== 'scenes' ? null : renderScenes(),
          tab !== 'trace' ? null : renderTrace(),
          tab !== 'sql' ? null : renderSql(),
          tab !== 'clients' ? null : renderClients(),
          tab !== 'tools' ? null : renderTools(),
          tab !== 'tools' ? null : renderResults(),
          tab !== 'tools' ? null : renderCatalogLimits(),
          tab !== 'share' ? null : renderShare(),
          tab !== 'share' ? null : renderDatasourceShare(),
          tab !== 'audit'
            ? null
            : h(
                Card,
                {
                  title: t('audit.title'),
                  aside: audit.entries.length ? String(audit.entries.length) : null,
                  actions: h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbmcp-btn is-small',
                      title: t('action.refresh'),
                      disabled: auditBusy,
                      onClick: refreshAudit,
                    },
                    t('action.refresh'),
                  ),
                },
                h(
                  'div',
                  { className: 'dbmcp-audit-toolbar' },
                  h('input', {
                    className: 'dbmcp-input dbmcp-audit-search',
                    type: 'search',
                    value: auditSearch,
                    placeholder: t('audit.search'),
                    'aria-label': t('audit.search'),
                    title: t('audit.searchHint'),
                    onChange: (event) => setAuditSearch(event.target.value),
                  }),
                  auditQuery.query
                    ? h('button', {
                        className: 'dbmcp-btn is-small',
                        type: 'button',
                        title: t('audit.searchClear'),
                        onClick: () => { setAuditSearch(''); void loadAudit({ query: '', offset: 0 }) },
                      }, t('audit.searchClear'))
                    : null,
                ),
                h(
                  'div',
                  { className: 'dbmcp-chips dbmcp-audit-filters' },
                  auditFilters.map((filter) =>
                    h(
                      'button',
                      {
                        key: filter.id,
                        type: 'button',
                        className: `dbmcp-chip${auditQuery.outcome === filter.id ? ' is-active' : ''}`,
                        'aria-pressed': auditQuery.outcome === filter.id,
                        onClick: () => { setAuditQuery((current) => ({ ...current, outcome: filter.id })); void loadAudit({ outcome: filter.id, offset: 0 }) },
                      },
                      filter.label,
                    ),
                  ),
                  h(
                    'select',
                    {
                      className: 'dbmcp-select dbmcp-audit-client-filter',
                      value: clientFilterValue,
                      'aria-label': t('audit.clientFilter'),
                      title: t('audit.clientFilterHint'),
                      onChange: (event) => { setAuditQuery((current) => ({ ...current, client: event.target.value })); void loadAudit({ client: event.target.value, offset: 0 }) },
                    },
                    h('option', { value: '' }, t('audit.clientFilter.all')),
                    /* The Host hands back `?` for the lines it cannot name a
                       caller for (written before the field existed). It is a
                       real bucket, but a bare `?` reads like a broken option,
                       so the label says what it means while the value stays
                       the token the filter compares. */
                    auditClients.map((client) =>
                      h('option', { key: client, value: client }, client === '?' ? t('audit.clientUnnamed') : client),
                    ),
                  ),
                ),
                audit.error
                  ? h('p', { className: 'dbmcp-hint is-warn' }, `${t('audit.readError')}: ${audit.error}`)
                  : null,
                audit.rotated
                  ? h(
                      'p',
                      { className: 'dbmcp-hint is-warn' },
                      `${t('audit.rotated')}: ${audit.rotated}`,
                    )
                  : null,
                audit.segments.length > 1
                  ? h('p', { className: 'dbmcp-hint' }, fmt(t('audit.segments'), { n: audit.segments.length }))
                  : null,
                audit.segmentsTruncated
                  ? h('p', { className: 'dbmcp-hint is-warn' }, t('audit.truncated'))
                  : null,
                h(
                  'div',
                  { className: 'dbmcp-audit-list' },
                  audit.entries.length === 0
                    ? h('div', { className: 'dbmcp-empty' }, auditQuery.query || auditQuery.outcome || auditQuery.client ? t('audit.filterEmpty') : t('audit.empty'))
                    : audit.entries.map((entry, index) =>
                          h(
                            'div',
                            {
                              className: [
                                'dbmcp-audit',
                                entry.ok ? null : 'is-error',
                                Number(entry.ms || 0) > 1000 ? 'is-very-slow' : Number(entry.ms || 0) > 500 ? 'is-slow' : null,
                              ]
                                .filter(Boolean)
                                .join(' '),
                              title: Number(entry.ms || 0) > 500 ? t('audit.slowHint') : undefined,
                              key: `${entry.at || 'entry'}-${index}`,
                            },
                            h(
                              'span',
                              { className: 'dbmcp-audit-time', title: localStamp(entry.at) },
                              localClock(entry.at),
                            ),
                            h('span', { className: 'dbmcp-audit-tool', title: entry.tool || '?' }, entry.tool || '?'),
                            h('span', { className: 'dbmcp-audit-client', title: t('audit.clientHint') }, entry.client || t('audit.clientUnnamed')),
                            h('span', { className: 'dbmcp-pill' }, entry.datasource || t('sources.default')),
                            h('span', { className: 'dbmcp-hint dbmcp-audit-ms' }, `${entry.ms ?? 0}ms`),
                            h(
                              'span',
                              { className: entry.ok ? 'dbmcp-audit-ok is-ok' : 'dbmcp-audit-ok is-error' },
                              entry.ok ? t('audit.ok') : t('audit.err'),
                            ),
                            /* A log line from an older version, or one written by
                               something that is not one of the two writers, can
                               carry a non-string `code` — and React throws on an
                               object child, which would take the whole tab down
                               rather than one row. A blank one would render an
                               empty span, so it counts as absent too. The visible
                               text stays the raw token; the hover explanation
                               comes from the dictionary that already names every
                               code the server can emit. */
                            typeof entry.code === 'string' && entry.code.trim()
                              ? h(
                                  'span',
                                  { className: 'dbmcp-hint dbmcp-audit-code', title: codeText(t, entry.code.trim()) || entry.code.trim() },
                                  entry.code.trim(),
                                )
                              : null,
                            typeof entry.rows === 'number'
                              ? h('span', { className: 'dbmcp-hint' }, t('audit.rows').replace('{n}', String(entry.rows)))
                              : null,
                            entry.sql ? h('code', { className: 'dbmcp-audit-sql' }, entry.sql) : null,
                            entry.error ? h('code', { className: 'dbmcp-audit-sql is-error' }, entry.error) : null,
                          ),
                        ),
                  audit.matched > 0
                    ? h(AuditPager, {
                        t,
                        auditPage,
                        auditPages,
                        auditBusy,
                        auditHasPrev,
                        auditHasNext,
                        auditPrev,
                        auditNext,
                        auditGo,
                        auditJumpGap,
                      })
                    : null,
                  h(
                    'div',
                    { className: 'dbmcp-audit-page-controls' },
                    h('span', { className: 'dbmcp-hint dbmcp-audit-summary' }, fmt(t('audit.pageTotal'), { matched: audit.matched, total: audit.total, page: auditPage, pages: auditPages })),
                    h(
                      'label',
                      { className: 'dbmcp-hint dbmcp-audit-pagesize-label' },
                      t('audit.pageSize'),
                      h(
                        'select',
                        {
                          className: 'dbmcp-select dbmcp-audit-pagesize',
                          /* The reader's pick, not the answered size: the
                             pager maths stays on the answered one (a new size
                             with an old row count would number the pages
                             wrongly), but the box must not snap back to the
                             old value while the new page is still loading. */
                          value: String(auditQuery.limit),
                          'aria-label': t('audit.pageSize'),
                          onChange: (event) => { void loadAudit({ limit: Number(event.target.value), offset: 0 }) },
                        },
                        AUDIT_PAGE_SIZES.map((size) => h('option', { key: size, value: String(size) }, String(size))),
                      ),
                    ),
                    h(
                      'label',
                      { className: 'dbmcp-hint dbmcp-audit-jump-label' },
                      t('audit.jumpTo'),
                      h('input', {
                        className: 'dbmcp-input dbmcp-audit-jump',
                        type: 'text',
                        inputMode: 'numeric',
                        value: auditJump,
                        placeholder: t('audit.jumpTo'),
                        'aria-label': t('audit.jumpTo'),
                        onChange: (event) => setAuditJump(event.target.value),
                        onBlur: commitAuditJump,
                        onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); commitAuditJump() } },
                      }),
                    ),
                  ),
                  h('p', { className: 'dbmcp-hint' }, t('audit.hint')),
                  h('p', { className: 'dbmcp-hint' }, t('audit.tz').replace('{zone}', zoneLabel())),
                  audit.file ? h('p', { className: 'dbmcp-hint' }, `${t('audit.file')}: ${audit.file}`) : null,
                ),
              ),
            )
      }

      /* Sub-views get the same full-width column the list uses: a bare Card in
         the panel's flex row would shrink to the intrinsic width of its inputs. */
      if (view.mode === 'create' || view.mode === 'edit' || view.mode === 'schema' || view.mode === 'import') {
        body = h('div', { className: 'dbmcp-grid is-single' }, body)
      }

      return h(
        'div',
        { className: 'dbmcp-page', style: palette },
        h('style', null, CSS),
        h(
          'header',
          { className: 'dbmcp-masthead' },
          /* There is no chat to go back to when the page is the whole product:
             DSH owns a window with a panel beside it, `dsh-db-mcp ui` does not. */
          standalone
            ? null
            : h(
                'button',
                { type: 'button', className: 'dbmcp-back', onClick: backToChat },
                h('span', { className: 'dbmcp-back-caret', 'aria-hidden': 'true' }, '‹'),
                t('header.backToChat'),
              ),
          h('h1', null, t('panel.title')),
          h('span', { className: 'dbmcp-sub' }, t('panel.subtitle')),
          h('span', { className: 'dbmcp-masthead-spacer' }),
          /* The docs button sits left of the status pills, on the same line, so
             it reads as an action rather than as a third status. It is an anchor
             and not a button: the target is a page in the reader's browser, and
             DSH's window hands http(s) opens to the OS browser. `rel="noreferrer"`
             matches `target="_blank"` — the docs page has no reason to see the
             app it was opened from. */
          h(
            'a',
            {
              className: 'dbmcp-docs',
              href: docsUrl(activeLocale(service)),
              target: '_blank',
              rel: 'noreferrer',
              title: t('header.docsHint'),
            },
            t('header.docs'),
            h('span', { className: 'dbmcp-docs-arrow', 'aria-hidden': 'true' }, '↗'),
          ),
          /* Only inside DSH: standalone the page already IS this, and the route
             that starts one refuses there. A button rather than a link because
             it asks the host to start a server and only then has an address —
             and the docs anchor is the one anchor this masthead is allowed. */
          standalone
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  className: 'dbmcp-docs dbmcp-webui',
                  title: t('header.webUiHint'),
                  disabled: webUiBusy,
                  onClick: () => void openStandaloneUi(),
                },
                webUiBusy ? t('header.webUiBusy') : t('header.webUi'),
                h('span', { className: 'dbmcp-docs-arrow', 'aria-hidden': 'true' }, '↗'),
              ),
          /* The last action before the status pills: a plain browser reload that
             re-reads saved data and DBeaver's groups, without calling the Host or
             interrupting database work. Available standalone as well as in DSH. */
          h(
            'button',
            {
              type: 'button',
              className: 'dbmcp-docs dbmcp-webui dbmcp-refresh',
              title: t('header.refreshHint'),
              onClick: () => window.location.reload(),
            },
            t('header.refreshPage'),
            h('span', { className: 'dbmcp-docs-arrow', 'aria-hidden': 'true' }, '↻'),
          ),
          webUiNotice ? h('span', { className: 'dbmcp-hint' }, webUiNotice) : null,
          webUiOccupied
            ? h(
                'span',
                { className: 'dbmcp-hint' },
                fmt(t('header.webUiOccupied'), { pid: webUiOccupied.pid, url: webUiOccupied.url }),
                ' ',
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dbmcp-btn is-small',
                    disabled: webUiBusy,
                    onClick: () => void openStandaloneUi(true),
                  },
                  t('header.webUiTakeOver'),
                ),
              )
            : null,
          webUiError ? h('span', { className: 'dbmcp-hint is-error' }, webUiError) : null,
          h(
            'span',
            { className: 'dbmcp-pill' },
            h('span', { className: 'dbmcp-dot ' + (apiOk ? 'is-ok' : state.status === 'error' ? 'is-error' : '') }),
            apiOk ? t('state.connected') : state.status === 'loading' ? t('state.loading') : t('state.failed'),
          ),
          data && data.plugin ? h('span', { className: 'dbmcp-pill' }, `${data.plugin.name} ${data.plugin.version}`) : null,
        ),
        h(
          'nav',
          { className: 'dbmcp-tabs', role: 'tablist' },
          TABS.map((entry) =>
            h(
              'button',
              {
                key: entry.id,
                type: 'button',
                role: 'tab',
                'aria-selected': tab === entry.id,
                className: 'dbmcp-tab' + (tab === entry.id ? ' is-active' : ''),
                onClick: () => selectTab(entry.id),
              },
              tabLabel(t, entry.id),
            ),
          ),
        ),
        notice
          ? h(
              'div',
              { className: 'dbmcp-notice' + (notice.isError ? ' is-error' : '') },
              h('span', null, notice.message || notice),
              h('button', { type: 'button', className: 'dbmcp-btn is-small', onClick: () => setNotice(null) }, '×'),
            )
          : null,
        /* The one widening waiting for its word. It sits above the tabs rather
           than inside the control that asked, because the controls are spread
           over the list, the bulk bar and the tools card, and one prompt with one
           shape is easier to trust than three that differ. */
        pendingDanger
          ? h(DangerConfirm, {
              t,
              word: pendingDanger.word,
              title: pendingDanger.title,
              lines: pendingDanger.lines,
              onCancel: () => setPendingDanger(null),
              onConfirm: () => {
                const request = pendingDanger
                setPendingDanger(null)
                request.run()
              },
            })
          : null,
        /* Stored-configuration errors belong to the page, not to one tab: they
           describe what the registry holds, so they read the same way whichever
           step the reader is on. There is no close button on purpose — the only
           thing that clears a line is fixing the source it names, and hiding the
           banner would leave a broken source looking healthy until someone
           pressed Test. */
        h(ProblemsCard, { t, report: problems, onSelect: openSource }),
        body,
      )
    }

    return {
      inject: ['slots', 'locale', 'layout', 'theme'],
      /** Parser and components exposed for the offline tests in dev/. */
      __test: {
        TABS,
        tabLabel,
        docsUrl,
        activeLocale,
        parseConnectionText,
        uniqueId,
        slugId,
        canonicalUrl,
        emptyDraft,
        draftFromSource,
        SourceForm,
        SchemaView,
        ImportView,
        ImportPick,
        ImportRow,
        ImportFolderNode,
        dbeaverImportTree,
        importPickState,
        nextImportSelection,
        /* The pager on its own, so a test can press its buttons instead of
           matching the markup it happens to be written in. */
        AuditPager,
        /* Where the reader left the schema tree, per source: pure enough to check
           without a browser, and the only thing that makes "next visit" true. */
        readSchemaOpen,
        writeSchemaOpen,
        forgetSchemaOpen,
        groupTables,
        mergeSchemaGroups,
        filterSchemaGroups,
        tableMatches,
        filterColumns,
        connectionMatches,
        /* Scene join suggestions: pure, so the offline tests can check every case. */
        foldName,
        columnFamily,
        typesJoin,
        linkCandidates,
        localClock,
        localStamp,
        auditParams,
        auditPageItems,
        TextInput,
        Switch,
        /* The accident guard around a write widening: the only thing between a
           stray click and a writable database, so the offline tests drive it. */
        DangerConfirm,
        nextReadOnly,
        /* Every way this page can hand a database over, in one place, so a test
           can enumerate them instead of trusting a list in a comment. */
        POWER_DOORS,
        powerDoor,
        Card,
        Breadcrumbs,
        MainPanel,
        SqlPanel,
        SourceRow,
        SqlSuggest,
        /* The ticked list narrowed to the sources that still exist. */
        sqlTargetsFor,
        /* The typed row cap made safe for the wire. */
        sqlRowCap,
        /* The completion's judgement: the word at the caret, the tables the
           statement names, and which of those the catalog knows. */
        sqlWordAt,
        sqlScope,
        sqlResolvable,
        sqlBareTable,
        sqlTableOwner,
        sqlBlankLiterals,
        /* What the dropdown offers, and the vocabulary it offers from. */
        sqlRank,
        sqlSuggest,
        /* Which sources the page still owes a catalog read, and which column
           reads are one read. Both are the wiring's own rules, so they are
           checked without a browser. */
        sqlCatalogWanted,
        sqlNeedsUnique,
        sqlColumnRead,
        sqlCatalogPath,
        sqlCatalogFillPath,
        sqlCatalogFillRead,
        sqlColumnPath,
        sqlColumnsOpening,
        sqlColumnError,
        sqlColumnLoaded,
        sqlCatalogFailed,
        sqlCatalogFilling,
        sqlCatalogFillFailed,
        SQL_KEYWORDS,
        /* The merged table's ordering and its filtered view — pure functions, so
           the rules are testable without a browser. */
        sqlCompare,
        sqlVisible,
        sqlTopVisible,
        /* Where an accepted completion leaves the caret. The React tests cannot
           reach a real textarea, so the rule is a function that takes the box it
           should move and a stub can stand in for it. */
        sqlApplyCaret,
        /* The five tints a merged row can wear, by source id. */
        sqlSourceTints,
        IdChip,
        kindBadge,
        probeFailed,
        probeReport,
        reportTarget,
        /* Configuration problems: the codes are host-side, the wording is here. */
        problemText,
        /* Failure envelopes: the code decides the wording, the Host's sentence is
           the fallback, and an unknown code must never be shown as a key. */
        codeText,
        failureText,
        messageOf,
        sourceErrors,
        ProblemsCard,
        StatusStrip,
        failedNameList,
        failedNamesLabel,
        FAILING_NAMES_SHOWN,
        WriteSwitch,
        sourceMatches,
        pickMatches,
        sectionOrder,
        sourceGroupNames,
        sourceGroupSections,
        SourceGroupList,
        reorderForDrop,
        paletteOf,
        parseColor,
        /* The panel's memory, so the offline tests can prove what it stores. */
        readPanel,
        writePanel,
        forgetPanel,
        draftForStorage,
        rawForStorage,
        createDraftFrom,
        /* Results are memory-only, and the tests need to see that they are. */
        keepResult,
        readResult,
      },
      apply(ctx) {
        localeService = ctx.locale
        layoutService = ctx.layout || null
        themeService = ctx.theme || null
        /* Two ways the active theme can change under us: the service tells its
           own subscribers, and the host echoes a theme/change event. Listen to
           both; either one invalidates the cached palette. */
        if (themeService && typeof themeService.subscribe === 'function') {
          ctx.effect(() => themeService.subscribe(refreshPalette))
        }
        if (typeof ctx.on === 'function') {
          ctx.effect(() => ctx.on('theme/change', refreshPalette))
        }
        /* A skin can repaint the body's attributes without the theme service
           seeing it (a wallpaper toggled in its own panel), so watch the probe
           too: the panel's tokens are read from the DOM, not from the snapshot. */
        ensureProbe()
        ctx.effect(() => {
          startProbeObserver()
          const onChange = () => {
            ensureProbe()
            syncProbeTokens()
          }
          /* The probe may be mounted later than this module, or replaced by a
             shell that re-renders the body; a timer-free observer over body's
             child list catches the first case without polling. */
          let bodyObserver = null
          if (typeof MutationObserver === 'function') {
            bodyObserver = new MutationObserver(onChange)
            bodyObserver.observe(document.body, { childList: true })
          }
          return () => {
            if (bodyObserver) bodyObserver.disconnect()
            if (probeObserver) {
              probeObserver.disconnect()
              probeObserver = null
            }
          }
        })
        ctx.effect(() => ctx.locale.register(NS, 'en', DICT.en))
        ctx.effect(() => ctx.locale.register(NS, 'zh', DICT.zh))

        const t = ctx.locale.bind(NS)

        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: 'db-mcp', order: 25, label: () => t('panel.title') },
            SidebarIcon,
          ),
        )

        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'db-mcp' }, MainPanel))
      },
    }
  },
})
