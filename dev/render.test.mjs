// Render smoke test: runs the React components of client.js with a stub React.
// It cannot check pixels, but it does prove that every component executes
// without throwing and produces the expected input controls.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')
const hostSource = fs.readFileSync(path.join(here, '..', 'src', 'host.js'), 'utf8')
const styleSource = fs.readFileSync(path.join(here, '..', 'client.parts', 'style.js'), 'utf8')
const appSource = fs.readFileSync(path.join(here, '..', 'client.parts', 'app.js'), 'utf8')

const ReactStub = {
  Fragment: 'fragment',
  // Like React: a function component is invoked and its output takes its place.
  createElement: (type, props, ...children) => {
    const element = { type, props: props || {}, children }
    if (typeof type === 'function') {
      return type({ ...(props || {}), children: children.length <= 1 ? children[0] : children })
    }
    return element
  },
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  useEffect: () => {},
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }),
  useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
}

let captured = null
const fakeWindow = { __ModuleLoader__: { load: (mod) => { captured = mod } } }
const requireShim = (id) => {
  if (id === 'react') return ReactStub
  throw new Error(`unexpected require: ${id}`)
}

new Function('window', 'require', source)(fakeWindow, requireShim)
const mod = captured.factory(requireShim)
const { SourceForm, SchemaView, MainPanel, emptyDraft, draftFromSource, DangerConfirm } = mod.__test

const t = (key) => key

function walk(node, visit) {
  if (node == null || typeof node !== 'object') return
  visit(node)
  for (const child of node.children || []) {
    if (Array.isArray(child)) child.forEach((item) => walk(item, visit))
    else walk(child, visit)
  }
}

function collect(tree, predicate) {
  const found = []
  walk(tree, (node) => {
    if (predicate(node)) found.push(node)
  })
  return found
}

/** Every string child in the tree — walk() only visits objects, so text needs its own pass. */
function texts(tree) {
  const found = []
  walk(tree, (node) => {
    for (const child of node.children || []) {
      if (typeof child === 'string') found.push(child)
      else if (Array.isArray(child)) for (const item of child) if (typeof item === 'string') found.push(item)
    }
  })
  return found
}

let passed = 0
const failures = []
function check(name, condition, extra) {
  if (condition) {
    passed += 1
    return
  }
  failures.push(`${name}${extra ? ` — ${extra}` : ''}`)
}

function render(name, factory, options) {
  let tree
  try {
    tree = factory()
  } catch (error) {
    check(name, false, String((error && error.message) || error))
    return null
  }
  check(name, tree != null && typeof tree === 'object')
  if (!tree || !options) return tree
  if (options.inputs != null) {
    const inputs = collect(tree, (node) => node.type === 'input')
    check(`${name}: input count`, inputs.length === options.inputs, `got ${inputs.length}`)
  }
  if (options.selects != null) {
    const selects = collect(tree, (node) => node.type === 'select')
    check(`${name}: select count`, selects.length === options.selects, `got ${selects.length}`)
  }
  if (options.details != null) {
    const details = collect(tree, (node) => node.type === 'details')
    check(`${name}: advanced block`, (details.length > 0) === options.details, `got ${details.length}`)
  }
  for (const label of options.labels || []) {
    const found = collect(
      tree,
      (node) =>
        (node.type === 'label' || (node.type === 'span' && node.props && node.props.className === 'dbmcp-form-label')) &&
        String(node.children[0]) === label,
    )
    check(`${name}: label ${label}`, found.length > 0)
  }
  return tree
}

/* The accident guard that stands between a stray click and a writable
   database. With an empty box it must refuse, name the word to type, and offer
   a way out that is not the confirm button. */
{
  let confirmed = 0
  let cancelled = 0
  const tree = render('danger confirm', () =>
    DangerConfirm({
      t,
      word: 'sales',
      title: 'Make sales writable',
      lines: ['sales will accept writes', 'not a security boundary'],
      onConfirm: () => {
        confirmed += 1
      },
      onCancel: () => {
        cancelled += 1
      },
    }),
  )
  if (tree) {
    const input = collect(tree, (node) => node.type === 'input')
    check('danger confirm: one box, empty to start', input.length === 1 && input[0].props.value === '')
    check('danger confirm: the box does not help autofill', input[0].props.autoComplete === 'off')
    check('danger confirm: the box starts focused', input[0].props.autoFocus === true)
    const buttons = collect(tree, (node) => node.type === 'button')
    check('danger confirm: two buttons', buttons.length === 2, `got ${buttons.length}`)
    check(
      'danger confirm: a confirm that is refusing until the word is typed',
      buttons[0].props.disabled === true && buttons[0].props.className.includes('is-danger'),
    )
    check('danger confirm: cancel is not the danger style', !buttons[1].props.className.includes('is-danger'))
    check('danger confirm: neither button fires on its own', confirmed === 0 && cancelled === 0)
    check(
      'danger confirm: the word to type is named',
      texts(tree).some((line) => line === 'danger.word'),
    )
    check(
      'danger confirm: the title says what is being allowed',
      texts(tree).includes('Make sales writable'),
    )
    check(
      'danger confirm: every consequence line is shown',
      texts(tree).includes('sales will accept writes') && texts(tree).includes('not a security boundary'),
    )
  }
}

const noop = () => {}

/* Every door that hands a database over has to be listed, and every listed door
   has to be reachable. The list lives in the source as data for exactly this
   reason: the bulk "make writable" button once cleared read-only on a whole
   selection with no word while the single-row switch beside it asked. */
{
  const { POWER_DOORS, powerDoor } = mod.__test
  check('power doors: the list is exported', Array.isArray(POWER_DOORS))
  check('power doors: seven doors', POWER_DOORS.length === 7, `got ${POWER_DOORS.length}`)
  check(
    'power doors: ids are unique',
    new Set(POWER_DOORS.map((door) => door.id)).size === POWER_DOORS.length,
  )
  check(
    'power doors: every door says what it grants and what to type',
    POWER_DOORS.every((door) => door.grants && door.word),
  )
  let refused = null
  try {
    powerDoor('not-a-door')
  } catch (error) {
    refused = String((error && error.message) || error)
  }
  check('power doors: an unlisted door refuses to ask', refused === 'unlisted power door: not-a-door', String(refused))
  check('power doors: a listed door is returned', powerDoor('bulk-read-only').word === 'writable')

  /* The guards in the source must all name a listed door — a typo or a new door
     added in a hurry shows up here rather than in a widening nobody asked for. */
  const unlisted = [...source.matchAll(/\b(?:setPendingDanger|askDanger)\(\{\s*kind: '([a-z-]+)'/g)]
    .map((match) => match[1])
    .filter((kind) => !POWER_DOORS.some((door) => door.id === kind))
  check('power doors: no prompt uses an unlisted kind', unlisted.length === 0, unlisted.join(', '))
  check(
    'power doors: every listed kind is raised somewhere',
    POWER_DOORS.every((door) => source.includes(`kind: '${door.id}'`)),
  )
}

/* The bulk button is the door that was missing its word. It must hand the work
   to bulkWritable(), which asks, rather than posting the widening itself. */
{
  const bulkBlock = source.slice(source.indexOf('const bulkWritable'), source.indexOf('const probe ='))
  check('bulk writable: the widening is asked about', /askDanger\(\{/.test(bulkBlock))
  check('bulk writable: the word is writable', /word: 'writable'/.test(bulkBlock))
  check(
    'bulk writable: the widening only runs after the word',
    /run: \(\) => runBulk\('readOnly', \{ readOnly: false \}\)/.test(bulkBlock),
  )
  const callsInRenderBulk = source.slice(source.indexOf('const renderBulk'), source.indexOf('const renderSourceRow'))
  check(
    'bulk writable: the button no longer posts directly',
    /onClick: \(\) => void bulkWritable\(\)/.test(callsInRenderBulk) &&
      !/runBulk\('readOnly', \{ readOnly: false \}\)/.test(callsInRenderBulk),
  )
}

const sqliteTree = render(
  'create form (sqlite)',
  () => SourceForm({ t, draft: emptyDraft(), editing: null, takenIds: [], onSaved: noop, onCancel: noop }),
  {
    inputs: 9,
    selects: 1,
    details: true,
    labels: ['form.paste', 'form.user', 'form.password', 'form.file'],
  },
)
if (sqliteTree) {
  const summary = collect(sqliteTree, (node) => node.type === 'summary')
  check('create form: more-settings summary', summary.length === 1 && texts(summary[0]).includes('form.more'))
  check('create form: smart-parsing tag', texts(sqliteTree).includes('form.smart'))
  check('create form: footer hint', texts(sqliteTree).includes('form.autoApply'))
  /* A new source starts read-only, and the DDL switch only means anything on a
     writable one — so the default form must not offer it at all. */
  check('create form: DDL stays hidden while the source is read-only', !texts(sqliteTree).includes('form.allowDdl'))
}

const writableDraft = emptyDraft()
writableDraft.readOnly = false
const writableTree = render(
  'create form (writable)',
  () => SourceForm({ t, draft: writableDraft, editing: null, takenIds: [], onSaved: noop, onCancel: noop }),
  { inputs: 9, selects: 1, details: true },
)
if (writableTree) {
  check('create form: DDL is its own switch once the source is writable', texts(writableTree).includes('form.allowDdl'))
}

/* The password box remembers where its value came from. A pasted string that
   carries no password must clear one this form filled in earlier — otherwise
   `<a>:<secret>@host` followed by `b@host` saves a's password under b's name.
   A value the reader typed is theirs and survives the same paste. The React
   stub's setState does nothing, so this is checked where the rule is written. */
{
  const fillBlock = source.slice(source.indexOf('const fillFrom = (result) =>'), source.indexOf('const onRawChange = (value) =>'))
  check('fill: the form remembers where the password came from', /passwordSource = 'auto'/.test(fillBlock))
  check(
    'fill: a string with a password overwrites and is marked automatic',
    /if \(result\.password\) \{\s*next\.password = result\.password\s*next\.passwordSource = 'auto'/.test(fillBlock),
    fillBlock.slice(0, 400),
  )
  check(
    'fill: a string without one clears only an automatic value',
    /else if \(prev\.passwordSource === 'auto'\) \{\s*next\.password = ''/.test(fillBlock),
    fillBlock.slice(0, 400),
  )
  check('fill: a typed password is never cleared by parsing', !/else \{\s*next\.password = ''/.test(fillBlock))
  const typedBlock = source.slice(source.indexOf("placeholder: draft.hasSecret ? '********' : t('form.passwordEmpty')"), source.indexOf('const renderSecretMissing'))
  check(
    'form: typing takes ownership of the password',
    /patch\(\{ password: value, passwordSource: value === '' \? '' : 'user' \}\)/.test(typedBlock) ||
      /passwordSource: value === '' \? '' : 'user'/.test(typedBlock),
    typedBlock.slice(0, 300),
  )
  check('form: a stored draft carries no password and no source', /password: '',\s*\/\* The saved draft never holds a value for this box/.test(source))
}

/* The state machine itself. The stub above cannot re-render, so the paste-then-
   paste sequence was only ever checked as source text; this section loads the
   same bundle with a stub whose `useState` really stores values and runs the
   form again after each keystroke, which is what the reader actually does. */
{
  const slots = []
  let slotIndex = 0
  const LiveStub = {
    Fragment: 'fragment',
    createElement: (type, props, ...children) => {
      const element = { type, props: props || {}, children }
      if (typeof type === 'function') {
        return type({ ...(props || {}), children: children.length <= 1 ? children[0] : children })
      }
      return element
    },
    useState: (initial) => {
      const at = slotIndex++
      if (at >= slots.length) slots[at] = typeof initial === 'function' ? initial() : initial
      return [
        slots[at],
        (next) => {
          slots[at] = typeof next === 'function' ? next(slots[at]) : next
        },
      ]
    },
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (value) => ({ current: value }),
    useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
  }
  let liveCaptured = null
  const liveWindow = {
    __ModuleLoader__: {
      load: (loaded) => {
        liveCaptured = loaded
      },
    },
  }
  const liveRequire = (id) => {
    if (id === 'react') return LiveStub
    throw new Error(`unexpected require: ${id}`)
  }
  new Function('window', 'require', source)(liveWindow, liveRequire)
  const liveMod = liveCaptured.factory(liveRequire).__test

  const liveDraft = liveMod.emptyDraft()
  const pass = () => {
    slotIndex = 0
    return liveMod.SourceForm({ t, draft: liveDraft, editing: null, takenIds: [], onSaved: noop, onCancel: noop })
  }
  const inputs = (tree) => collect(tree, (node) => node.type === 'input')
  const passwordOf = (tree) => {
    const field = inputs(tree).find((node) => node.props.type === 'password')
    return field ? field.props.value : null
  }
  const rawFieldOf = (tree) => inputs(tree)[0]
  const type = (tree, text) => {
    rawFieldOf(tree).props.onChange({ target: { value: text } })
  }
  const typePassword = (tree, text) => {
    const field = inputs(tree).find((node) => node.props.type === 'password')
    field.props.onChange({ target: { value: text } })
  }

  let liveTree = pass()
  check('live form: starts with an empty password box', passwordOf(liveTree) === '')
  type(liveTree, 'postgresql://alice:s3cret@db1.internal:5432/app')
  liveTree = pass()
  check('live form: a string with a password fills the box', passwordOf(liveTree) === 's3cret', String(passwordOf(liveTree)))
  type(liveTree, 'postgresql://bob@db2.internal:5432/other')
  liveTree = pass()
  check(
    'live form: the next string without one clears what the parser filled in',
    passwordOf(liveTree) === '',
    String(passwordOf(liveTree)),
  )
  check(
    'live form: and the user really is the new one',
    String((inputs(liveTree)[1] || { props: {} }).props.value) === 'bob',
    String((inputs(liveTree)[1] || { props: {} }).props.value),
  )
  typePassword(liveTree, 'typed-by-hand')
  liveTree = pass()
  check('live form: typing fills the box', passwordOf(liveTree) === 'typed-by-hand', String(passwordOf(liveTree)))
  type(liveTree, 'postgresql://carol@db3.internal:5432/third')
  liveTree = pass()
  check(
    'live form: a string without a password leaves a typed one alone',
    passwordOf(liveTree) === 'typed-by-hand',
    String(passwordOf(liveTree)),
  )
  type(liveTree, 'postgresql://dave:from-string@db4.internal:5432/fourth')
  liveTree = pass()
  check('live form: a string with a password still overwrites a typed one', passwordOf(liveTree) === 'from-string', String(passwordOf(liveTree)))
  typePassword(liveTree, '')
  liveTree = pass()
  type(liveTree, 'postgresql://erin@db5.internal:5432/fifth')
  liveTree = pass()
  check(
    'live form: an emptied box is nobody\'s value, so a later paste leaves it empty',
    passwordOf(liveTree) === '',
    String(passwordOf(liveTree)),
  )

  /* A second way to move the target: nothing is pasted at all. The structured
     fields below the paste box edit the same draft, so typing another user over
     a string that carried `alice:s3cret` used to leave the secret in the box and
     save it under the new name — the paste-time rule never ran. */
  const typeUser = (tree, text) => {
    const field = inputs(tree)[1]
    field.props.onChange({ target: { value: text } })
  }
  type(liveTree, 'postgresql://alice:s3cret@db1.internal:5432/app')
  liveTree = pass()
  check('live form: the pasted secret is in the box before the target moves', passwordOf(liveTree) === 's3cret', String(passwordOf(liveTree)))
  typeUser(liveTree, 'bob')
  liveTree = pass()
  check(
    'live form: editing the user drops the password the string filled in',
    passwordOf(liveTree) === '',
    String(passwordOf(liveTree)),
  )
  check(
    'live form: and says why the box is empty',
    texts(liveTree).includes('form.passwordDropped'),
    texts(liveTree).slice(-4).join(','),
  )
  check(
    'live form: the hint goes away once a password is typed for the new target',
    (() => {
      typePassword(liveTree, 'for-bob')
      const next = pass()
      return passwordOf(next) === 'for-bob' && !texts(next).includes('form.passwordDropped')
    })(),
  )
  liveTree = pass()
  typeUser(liveTree, 'carol')
  liveTree = pass()
  check(
    'live form: a typed password survives the same edit',
    passwordOf(liveTree) === 'for-bob',
    String(passwordOf(liveTree)),
  )
}

const pgDraft = emptyDraft()
pgDraft.kind = 'postgres'
pgDraft.config = { ...pgDraft.config, host: 'localhost', port: '5432', database: 'app', user: 'alice' }
render(
  'create form (postgres)',
  () => SourceForm({ t, draft: pgDraft, editing: null, takenIds: ['app'], onSaved: noop, onCancel: noop }),
  { inputs: 12, selects: 2, details: true, labels: ['form.host', 'form.port', 'form.database'] },
)

const oracleDraft = emptyDraft()
oracleDraft.kind = 'oracle'
oracleDraft.config = { ...oracleDraft.config, host: 'ora', port: '1521', serviceName: 'XEPDB1', user: 'system' }
render(
  'create form (oracle)',
  () => SourceForm({ t, draft: oracleDraft, editing: null, takenIds: [], onSaved: noop, onCancel: noop }),
  { labels: ['form.serviceName', 'form.sid'] },
)

const editingDraft = draftFromSource({
  id: 'chinook',
  name: 'Chinook',
  kind: 'sqlite',
  readOnly: true,
  hasSecret: false,
  config: { file: 'C:\\data\\chinook.db' },
})
const editTree = render(
  'edit form (sqlite)',
  () => SourceForm({ t, draft: editingDraft, editing: { id: 'chinook' }, takenIds: ['chinook'], onSaved: noop, onCancel: noop }),
  { labels: ['form.paste', 'form.file'] },
)
if (editTree) {
  const idInput = collect(editTree, (node) => node.type === 'input' && node.props.disabled === true)
  check('edit form: identifier is locked', idInput.length === 1, `got ${idInput.length}`)
  const firstInput = collect(editTree, (node) => node.type === 'input')[0]
  check(
    'edit form: connection box is prefilled',
    Boolean(firstInput) && String(firstInput.props.value || '').includes('chinook.db'),
    JSON.stringify(firstInput && firstInput.props.value),
  )
}

/* A writable source edited to another target: the two permissions belong to the
   connection they were granted for, so the form must show them gone rather than
   keep displaying the old yes. The server resets both on save; this is the half
   that stops the person from being surprised by it. */
{
  const writableSource = {
    id: 'shop',
    name: 'Shop',
    kind: 'postgres',
    readOnly: false,
    allowDdl: true,
    hasSecret: true,
    config: { host: 'db.internal', port: 5432, database: 'shop', user: 'alice' },
  }
  const typed = draftFromSource(writableSource)
  typed.config = { ...typed.config, host: 'other.internal' }
  const movedTree = render(
    'edit form (target moved)',
    () => SourceForm({ t, draft: typed, editing: writableSource, takenIds: ['shop'], onSaved: noop, onCancel: noop }),
    {},
  )
  if (movedTree) {
    check('moved target: the withdrawal is said out loud', texts(movedTree).includes('form.permissionsWithdrawn'))
    const switches = collect(movedTree, (node) => node.type === 'button' && node.props.role === 'switch')
    check('moved target: the DDL switch is disabled', switches.some((node) => node.props.disabled === true))
    check('moved target: no DDL switch shows on', !switches.some((node) => node.props.disabled === true && node.props['aria-checked'] === 'true'))
  }

  const unchangedTree = render(
    'edit form (target unchanged)',
    () => SourceForm({ t, draft: draftFromSource(writableSource), editing: writableSource, takenIds: ['shop'], onSaved: noop, onCancel: noop }),
    {},
  )
  if (unchangedTree) {
    check('unchanged target: nothing is withdrawn', !texts(unchangedTree).includes('form.permissionsWithdrawn'))
    const switches = collect(unchangedTree, (node) => node.type === 'button' && node.props.role === 'switch')
    check('unchanged target: the switches stay live', switches.every((node) => node.props.disabled !== true))
  }
}

const panel = render('main panel', () => MainPanel({ t: (key) => key, useResource: undefined, useWorkspaces: undefined }))
if (panel) {
  const header = collect(panel, (node) => node.type === 'h1')
  check('main panel: title rendered', header.length === 1)
  const tabs = collect(panel, (node) => node.type === 'button' && node.props.role === 'tab')
  check('main panel: twelve tabs', tabs.length === 12, String(tabs.length))
  check(
    'main panel: first tab is active',
    tabs.length === 12 && tabs[0].props['aria-selected'] === true && tabs[1].props['aria-selected'] === false,
  )
  check(
    'main panel: the share tab is its own step',
    mod.__test.TABS.some((tab) => tab.id === 'share') && mod.__test.tabLabel((key) => key, 'share') === 'tab.share',
  )
  check(
    'main panel: the tools tab is its own step',
    mod.__test.TABS.some((tab) => tab.id === 'tools') && mod.__test.tabLabel((key) => key, 'tools') === 'tab.tools',
  )
  const order = mod.__test.TABS.map((tab) => tab.id)
  check(
    'main panel: the setup tabs sit before the working tabs',
    order.join(',').startsWith('list,create,import,clients,runtime,tools,audit,'),
    order.join(','),
  )
  check(
    'main panel: the working tabs close the row, with share last',
    order.join(',').endsWith('graph,scenes,trace,sql,share'),
    order.join(','),
  )
  check(
    'main panel: the trace tab sits after the audit log',
    order.indexOf('audit') < order.indexOf('trace'),
    order.join(','),
  )
  check(
    'main panel: the tabs line up left to right',
    tabs.length === 12 && tabs.map((node) => texts(node).join('')).join(',') === order.map((id) => `tab.${id}`).join(','),
    tabs.map((node) => texts(node).join('')).join(','),
  )
  const back = collect(panel, (node) => node.type === 'button' && node.props.className === 'dbmcp-back')
  check('main panel: back-to-chat button', back.length === 1, String(back.length))
  /* The masthead used to carry a Star link out to the repository. It read as a
     third status pill next to the connection and version ones, so it moved out:
     the masthead states the panel's state and nothing else. The docs link is the
     one deliberate exception — it is not a pill, it says where it goes, and the
     address is the repository README, which is the index of every other page. */
  const star = collect(panel, (node) => node.type === 'a' && String(node.props.className).includes('dbmcp-star'))
  check('main panel: no star link in the masthead', star.length === 0, String(star.length))
  const mastheadLinks = collect(panel, (node) => node.type === 'a' && String(node.props.className).includes('dbmcp-pill'))
  check('main panel: the masthead carries no links at all', mastheadLinks.length === 0, String(mastheadLinks.length))
  const docs = collect(panel, (node) => node.type === 'a' && node.props.className === 'dbmcp-docs')
  check('main panel: one docs link in the masthead', docs.length === 1, String(docs.length))
  if (docs.length === 1) {
    check(
      'main panel: the docs link opens the repository README',
      String(docs[0].props.href) === 'https://github.com/halcyon6669/dsh-db-mcp/blob/main/README.md',
      String(docs[0].props.href),
    )
    check(
      'main panel: the docs link opens away from the panel',
      docs[0].props.target === '_blank' && docs[0].props.rel === 'noreferrer',
      `${docs[0].props.target} / ${docs[0].props.rel}`,
    )
    check('main panel: the docs link is labelled and has a tooltip', texts(docs[0]).join('').includes('header.docs') && docs[0].props.title === 'header.docsHint')
  }
  /* The docs button follows the reader: a Chinese reader lands on README.zh.md,
     everyone else on README.md, and an unknown locale must not produce a broken
     address — it falls through to the English page. */
  const { docsUrl } = mod.__test
  check('docs link: zh takes the Chinese README', docsUrl('zh') === 'https://github.com/halcyon6669/dsh-db-mcp/blob/main/README.zh.md', docsUrl('zh'))
  check('docs link: a regional zh tag takes the Chinese README too', docsUrl('zh-CN') === 'https://github.com/halcyon6669/dsh-db-mcp/blob/main/README.zh.md', docsUrl('zh-CN'))
  check('docs link: en takes the English README', docsUrl('en') === 'https://github.com/halcyon6669/dsh-db-mcp/blob/main/README.md', docsUrl('en'))
  check('docs link: no locale still lands on a real page', docsUrl('') === 'https://github.com/halcyon6669/dsh-db-mcp/blob/main/README.md' && docsUrl(undefined) === docsUrl(''), docsUrl(undefined))
  /* Two locale services exist: DSH's answers getLocale(), the standalone page's
     shell only has a `language` getter. Reading one alone pinned the standalone
     panel to the English page, so both shapes are pinned here. */
  const { activeLocale } = mod.__test
  check('locale read: a missing service is an empty id', activeLocale(null) === '' && activeLocale(undefined) === '', String(activeLocale(null)))
  check('locale read: the DSH shape reads the snapshot', activeLocale({ getLocale: () => ({ active: 'zh', revision: 3 }) }) === 'zh')
  check('locale read: the standalone shape reads language', activeLocale({ language: 'zh' }) === 'zh', activeLocale({ language: 'zh' }))
  check('locale read: a snapshot without active falls back to language', activeLocale({ getLocale: () => ({}), language: 'zh' }) === 'zh')
  check('locale read: neither shape answers means no locale', activeLocale({}) === '', JSON.stringify(activeLocale({})))
  const crumbs = collect(panel, (node) => node.props.className === 'dbmcp-crumbs')
  check('main panel: tabs replace the breadcrumb trail', crumbs.length === 0, String(crumbs.length))
  const toolbar = collect(panel, (node) => node.props.className === 'dbmcp-toolbar')
  check('main panel: no second navigation row', toolbar.length === 0, `got ${toolbar.length}`)
}

// The panel comes back where it was left. Node has no localStorage, so a
// minimal one is installed for these checks and removed afterwards; the
// storage layer must work with whatever the browser hands it.
const { readPanel, writePanel, forgetPanel, draftForStorage, rawForStorage, createDraftFrom } = mod.__test
const { keepResult, readResult } = mod.__test
if (typeof readPanel !== 'function' || typeof writePanel !== 'function' || typeof keepResult !== 'function') {
  check('panel memory: exported for testing', false, 'storage helpers missing')
} else {
  check('panel memory: no storage means an empty memory, not a crash', JSON.stringify(readPanel()) === '{}')
  check(
    'panel memory: a draft is stored without its password',
    (draftForStorage({ ...emptyDraft(), password: 'hunter2' }) || {}).password === '',
  )
  check(
    'panel memory: a pasted string that carries a password is not stored',
    rawForStorage('postgres://alice:hunter2@db:5432/app') === '',
  )
  const plainUrl = 'postgres://db:5432/app'
  check('panel memory: a pasted string without a password is kept', rawForStorage(plainUrl) === plainUrl)

  const bag = new Map()
  globalThis.localStorage = {
    getItem: (key) => (bag.has(key) ? bag.get(key) : null),
    setItem: (key, value) => bag.set(key, String(value)),
    removeItem: (key) => bag.delete(key),
  }
  writePanel({ tab: 'list', query: 'SO-1001' })
  check(
    'panel memory: values are written under one key',
    bag.size === 1 && JSON.parse([...bag.values()][0]).query === 'SO-1001',
  )
  /* The list page only renders its strip once the sources have loaded, so the
     seeded search text is checked in the source rather than in a tree. */
  check(
    'panel memory: the list page seeds its search and filter from memory',
    /const \[query, setQuery\] = React\.useState\(\(\) => String\(savedPanel\.query \|\| ''\)\)/.test(source) &&
      /const \[filter, setFilter\] = React\.useState\(\(\) => String\(savedPanel\.filter \|\| 'all'\)\)/.test(source) &&
      /Array\.isArray\(savedPanel\.collapsed\)/.test(source),
  )
  writePanel({ tab: 'trace' })
  const reopened = render('main panel', () => MainPanel({ t: (key) => key, useResource: undefined, useWorkspaces: undefined }))
  if (reopened) {
    const reopenedTabs = collect(reopened, (node) => node.type === 'button' && node.props.role === 'tab')
    const traceTab = reopenedTabs.find((node) => texts(node).join('') === 'tab.trace')
    check(
      'panel memory: the tab it was left on is the one that opens',
      Boolean(traceTab) && traceTab.props['aria-selected'] === true,
      JSON.stringify(reopenedTabs.map((node) => [texts(node).join(''), node.props['aria-selected']])),
    )
  }
  writePanel({ tab: 'no-such-tab' })
  const fallback = render('main panel', () => MainPanel({ t: (key) => key, useResource: undefined, useWorkspaces: undefined }))
  if (fallback) {
    const fallbackTabs = collect(fallback, (node) => node.type === 'button' && node.props.role === 'tab')
    check('panel memory: a tab that no longer exists falls back to the list', fallbackTabs[0].props['aria-selected'] === true)
  }
  writePanel({ createDraft: { ...emptyDraft(), name: 'typed-but-unsaved' } })
  check(
    'panel memory: the half-typed new source is laid over a fresh draft',
    createDraftFrom(emptyDraft()).name === 'typed-but-unsaved',
  )
  forgetPanel('createDraft')
  check('panel memory: forgetting one slice keeps the rest', readPanel().tab === 'no-such-tab' && !('createDraft' in readPanel()))

  /* A result is kept in the module's memory, never in the browser store: it is
     derived data that carries somebody's rows. These checks pin both halves of
     that rule — the last answer comes back, and no row is ever written down. */
  keepResult('trace', { steps: [{ table: 't_order', rows: 1 }], summary: { steps: 1 } })
  const kept = readResult('trace')
  check(
    'panel memory: the last answer survives the panel being reopened',
    kept && kept.steps.length === 1 && kept.summary.steps === 1,
  )
  check(
    'panel memory: an empty answer clears the last one instead of keeping it',
    (keepResult('trace', null), readResult('trace') === null),
  )
  check(
    'panel memory: results are never written to the browser store',
    ![...bag.values()].some((value) => value.includes('t_order')) &&
      !('trace' in readPanel()) &&
      !('graph' in readPanel()),
  )
  check(
    'panel memory: both result pages seed themselves from memory',
    /const \[graph, setGraphState\] = React\.useState\(\(\) => readResult\('graph'\)\)/.test(source) &&
      /const \[trace, setTraceState\] = React\.useState\(\(\) => readResult\('trace'\)\)/.test(source) &&
      !/const \[trace, setTrace\] = React\.useState\(null\)/.test(source) &&
      !/const \[graph, setGraph\] = React\.useState\(null\)/.test(source),
  )
  delete globalThis.localStorage
}

/* Select-all works on what the search box and the filter chip left on screen,
   not on every row in the file: a narrowed list must not quietly select sources
   the reader cannot see. The rule runs inside MainPanel's closure, so it is
   pinned in the source the way the other list-page rules are. */
check(
  'list page: select all takes the visible rows, never the hidden ones',
  /const visibleIds = visibleSources\.map\(\(source\) => source\.id\)/.test(source) &&
    /const allVisible = visibleIds\.length > 0 && visibleIds\.every\(\(id\) => selected\.includes\(id\)\)/.test(source) &&
    /setSelected\(allVisible \? \[\] : visibleIds\.slice\(\)\)/.test(source),
)
check(
  'list page: the select-all button says how many it will take',
  /title: allVisible \? t\('sources\.selectNone'\) : fmt\(t\('sources\.selectAll'\), \{ n: visibleIds\.length \}\)/.test(source) &&
    /disabled: visibleIds\.length === 0/.test(source) &&
    /allVisible \? t\('sources\.selectNone'\) : fmt\(t\('sources\.selectAll'\), \{ n: visibleIds\.length \}\)/.test(source),
)

check(
  'trace page: saving a walk as a scene sends the note the form asked for',
  /const saveTraceAsScene = async \(name, tables, note\) => \{/.test(source) &&
    /note: String\(note \|\| ''\)\.trim\(\),/.test(source) &&
    /saveTraceAsScene\(traceSceneDraft\.name, traceSceneTables, traceSceneDraft\.note\)/.test(source),
)
check(
  'trace page: a walk that names an existing scene says it will overwrite it',
  /const draftOverwrite =/.test(source) &&
    /t\('scene\.overwrites'\)/.test(source) &&
    /draftOverwrite \? t\('scene\.overwrite'\) : t\('scene\.save'\)/.test(source),
)

/* The Scenes tab edits a membership list and nothing else. These rules are the
   ones a future reader would break by accident — writing an edge into the scene
   file, deleting the scene together with its joins, or hiding the panel's only
   way to connect two members — so they are pinned in the source. */
const sceneCard = source.slice(source.indexOf('const renderScenes = () =>'), source.indexOf('const renderTrace = () =>'))
const sceneLogic = source.slice(source.indexOf('const loadSceneRows ='), source.indexOf('const renderScenes = () =>'))
check('scenes page: it is its own tab between relations and the walk', /tab !== 'scenes' \? null : renderScenes\(\)/.test(source))
check(
  'scenes page: the tab sits between relations and the walk',
  (() => {
    const order = mod.__test.TABS.map((tab) => tab.id)
    return order.indexOf('scenes') + 1 === order.indexOf('trace') && order.indexOf('scenes') - 1 === order.indexOf('graph')
  })(),
  mod.__test.TABS.map((tab) => tab.id).join(','),
)
check(
  'scenes page: adding a join goes to the relation graph, never into the scene',
  /const openInGraph = \(edgeId, preset\) => \{/.test(source) &&
    /setView\(\{ mode: 'graph' \}\)/.test(source) &&
    /setGraphForm\(preset \|\| null\)/.test(source) &&
    /apiPost\('\/scenes\/save', \{[^}]*tables/s.test(sceneLogic) &&
    !/apiPost\('\/relations\/propose'/.test(sceneLogic),
)
check(
  'scenes page: deleting says the joins stay',
  /t\('scene\.deleteNote'\)/.test(sceneCard) && /'scene\.deleteNote'/.test(source),
)
check(
  'scenes page: the isolated group is absent when no member is stranded',
  /const isolatedBlock = isolated\.length === 0\s*\n?\s*\? null/.test(sceneCard),
)
check(
  'scenes page: a rename keeps the id so it cannot fork a second scene',
  /scene_id: draft\.id \|\| undefined/.test(sceneLogic) && /name,/.test(sceneLogic),
)
check(
  'scenes page: the rail scrolls instead of stretching the page',
  /\.dbmcp-scene-list \{[\s\S]{0,220}max-height: 420px;[\s\S]{0,80}overflow: auto;/.test(source),
)
check(
  'scenes page: a new draft is not cleared by the row it is not following',
  /const \[sceneNew, setSceneNew\] = React\.useState\(false\)/.test(source) &&
    /if \(sceneNew\) return/.test(sceneLogic) &&
    /setSceneNew\(true\)/.test(source),
)
check(
  'scenes page: a cleared note is sent as an empty string, so it can be removed',
  /note: String\(draft\.note \|\| ''\)\.trim\(\),/.test(sceneLogic) &&
    !/note: String\(draft\.note \|\| ''\)\.trim\(\) \|\| undefined/.test(sceneLogic),
)
check(
  'scenes page: a join opens the row it names on the relation graph',
  /id: `dbmcp-edge-\$\{edge\.id\}`/.test(source) &&
    /document\.getElementById\(`dbmcp-edge-\$\{edgeId\}`\)/.test(source) &&
    /scrollIntoView\(\{ block: 'center', behavior: 'smooth' \}\)/.test(source) &&
    /setGraphOpen\(edgeId \|\| ''\)/.test(source),
)
check(
  'scenes page: every scene button names itself for a screen reader',
  /'aria-label': `\$\{scene\.name\} — \$\{fmt\(t\('trace\.sceneTables'\), \{ n: scene\.tableCount \}\)\}`/.test(sceneCard) &&
    /'aria-label': `\$\{t\('scene\.removeTable'\)\}: \$\{table\}`/.test(sceneCard) &&
    /'aria-label': `\$\{t\('scene\.addLink'\)\}: \$\{table\}`/.test(sceneCard),
)
check(
  'scenes page: a stranded member says whether its joins leave the scene',
  /t\('scene\.noJoinAtAll'\)/.test(sceneCard) &&
    /t\('scene\.joinsOutside'\)/.test(sceneCard) &&
    /fmt\(t\('scene\.adopt'\), \{ n: name \}\)/.test(sceneCard) &&
    /outsideOf = \(table\) =>/.test(sceneCard),
)
check(
  'scenes page: adopting a table saves the membership list, never an edge',
  /const adoptIntoScene = async \(table\) =>/.test(sceneLogic) &&
    /apiPost\('\/scenes\/save', \{/.test(sceneLogic) &&
    !/adoptIntoScene[\s\S]{0,400}relations\/propose/.test(sceneLogic),
)
check(
  'scenes page: a wide catalogue is capped and the rest are counted',
  /const CATALOG_LIMIT = 20/.test(sceneCard) &&
    /catalogue\.slice\(0, CATALOG_LIMIT\)/.test(sceneCard) &&
    /fmt\(t\('scene\.moreTables'\), \{ n: hiddenCount \}\)/.test(sceneCard),
)
// The business-key rows offer a column picker for every member, so their
// columns must be read when the scene opens — not only for the one table whose
// candidate list was expanded. Missing that left every picker saying "checking"
// for ever, which the Phase C screenshot pass caught.
check(
  'scenes page: the columns of every member are read, not only the expanded one',
  /const sceneMemberKey = \(\(sceneEdit && sceneEdit\.tables\) \|\| \[\]\)\.map\(\(name\) => foldName\(name\)\)\.sort\(\)\.join\('\|'\)/.test(
    sceneLogic,
  ) &&
    /for \(const name of \(sceneEdit && sceneEdit\.tables\) \|\| \[\]\) void loadSceneColumns\(name\)/.test(sceneLogic) &&
    /setSceneColumns\(\{\}\)[\s\S]{0,160}\[sceneTarget\]/.test(sceneLogic),
)
check(
  'scenes page: the join path wraps at narrow width instead of ellipsis',
  /\.dbmcp-scene-link \.dbmcp-edge-path \{[\s\S]{0,220}overflow-wrap: anywhere;/.test(source) &&
    !/\.dbmcp-scene-link \.dbmcp-edge-path \{[\s\S]{0,220}text-overflow: ellipsis/.test(source),
)
check(
  'scenes page: a jumped-to join is visibly focused',
  /\$\{open \? ' is-focus' : ''\}/.test(source) &&
    /\.dbmcp-edge\.is-focus \{[\s\S]{0,160}outline: 2px solid var\(--dsw-alias-brand-primary\)/.test(source),
)
check(
  'trace page: the save-as button steps aside once its form is open',
  /traceSceneDraft\s*\n\s*\? null\s*\n\s*: h\(/.test(source) &&
    /'aria-label': t\('scene\.saveAs'\)/.test(source),
)

// Batch 1: the preview tries the DRAFT, not only a saved scene. These are
// source-level because the stub's fetch never resolves an apiPost payload.
check(
  'scenes page: the preview sends the draft aliases and tables, no scene_id',
  /apiPost\('\/scenes\/preview-aliases', \{[\s\S]{0,220}aliases,[\s\S]{0,120}tables:/.test(sceneLogic) &&
    !/preview-aliases[\s\S]{0,300}scene_id: draft\.id/.test(sceneLogic),
)
check(
  'scenes page: an unsaved scene still shows the preview',
  /const previewBlock = !draft\s*\n\s*\? null/.test(sceneCard) &&
    !/const previewBlock = !draft \|\| !draft\.id/.test(sceneCard),
)
check(
  'scenes page: a key with no column is not sent to the preview',
  /if \(Object\.keys\(aliases\)\.length === 0\) \{[\s\S]{0,120}t\('scene\.noTrialKeys'\)/.test(sceneLogic),
)
check(
  'scenes page: editing keys or members clears a stale preview and the ack',
  /hasOwnProperty\.call\(changes, 'aliases'\) \|\| Object\.prototype\.hasOwnProperty\.call\(changes, 'tables'\)/.test(sceneLogic) &&
    /setScenePreview\(null\)[\s\S]{0,120}setSceneZeroAck\(false\)/.test(sceneLogic),
)
check(
  'scenes page: a zero hit is flagged independently of the warning',
  /item\.zeroHits === true \|\| \(!item\.hits && !item\.warning\)/.test(sceneCard) &&
    /zeroHits \|\| item\.hits \? String\(item\.hits \|\| 0\) : '—'/.test(sceneCard),
)


const schemaView = render('schema view', () =>
  SchemaView({ t, source: { id: 'chinook', name: 'Chinook', kind: 'sqlite' }, onBack: noop }),
)
if (schemaView) {
  const backButton = collect(
    schemaView,
    (node) => node.type === 'button' && String(node.children[0]) === 'action.back',
  )
  check('schema view: no page-level back button (breadcrumb owns navigation)', backButton.length === 0, `got ${backButton.length}`)
  // The card header already names the source, so the view must not repeat it.
  const repeated = texts(schemaView).filter((text) => text.includes('schema.title'))
  check('schema view: the title appears once, in the card header', repeated.length === 0, `got ${repeated.length}`)
}

// A catalog can hand out names longer than the rail is wide (GaussDB's
// global_plancache_status…). Pixels are out of reach here, so pin the rules that
// do the work: the name truncates and keeps its full value in `title`, and the
// kind pill never shrinks to make room for it.
const schemaNameRule = source.slice(source.indexOf('.dbmcp-schema-name {'), source.indexOf('.dbmcp-schema-name {') + 260)
check('schema list: the name truncates', schemaNameRule.includes('text-overflow: ellipsis'), schemaNameRule.slice(0, 80))
check('schema list: the name may shrink', schemaNameRule.includes('min-width: 0'), schemaNameRule.slice(0, 80))
check(
  'schema list: the kind pill keeps its width',
  /\.dbmcp-schema-table \.dbmcp-pill \{[^}]*flex: 0 0 auto/.test(source),
)
check('schema list: the name carries the full value as a title', source.includes("title: table.name"))
check(
  'schema list: one column when the panel is narrow',
  source.includes('@container (max-width: 560px)') && source.includes('container-type: inline-size'),
)
// The form row sizes itself against the panel, not the viewport: before the
// container query below existed, the two- and three-column rows ran past the
// right edge of a narrow sidebar and their right-hand fields were cut off.
const formRule = source.slice(source.indexOf('.dbmcp-form.is-page {'), source.indexOf('.dbmcp-form.is-page {') + 700)
check('source form: it is its own container', formRule.includes('container-type: inline-size'), formRule.slice(0, 90))
check(
  'source form: wide rows fold to one column',
  /@container \(max-width: 560px\) \{\s*\.dbmcp-form-section\.is-two,\s*\.dbmcp-form-section\.is-three \{\s*grid-template-columns: minmax\(0, 1fr\)/
    .test(source),
)

// Required-field marking only shows up after a save attempt, so check the input
// primitive can carry the state the form turns on.
const { TextInput } = mod.__test
const plainInput = TextInput({ value: '', onChange: noop })
const markedInput = TextInput({ value: '', onChange: noop, invalid: true })
check('input: unmarked by default', plainInput.props.className === 'dbmcp-input', plainInput.props.className)
check(
  'input: invalid marks the field',
  markedInput.props.className === 'dbmcp-input is-invalid' && markedInput.props['aria-invalid'] === 'true',
  JSON.stringify(markedInput.props),
)
/* `TextInput` already hands `onChange` the text, so a prop that is itself a
   curried setter (`remember('key', set)` returns `(value) => ...`) must be
   passed through as it is. Wrapping it again called the setter with the event
   and threw on the first keystroke — this drives the real prop, not its text. */
{
  const seen = []
  const curried = (value) => seen.push(value)
  const wired = TextInput({ value: '', onChange: curried })
  wired.props.onChange({ target: { value: 'order' } })
  check('input: a curried setter receives the text, not the event', seen.length === 1 && seen[0] === 'order', JSON.stringify(seen))
}

// The table list is grouped per schema and filterable; both helpers are pure so
// they can be checked without a live MCP server.
const { groupTables, tableMatches, connectionMatches } = mod.__test
const grouped = groupTables([
  { name: 'orders', schema: 'sales' },
  { name: 'customers', schema: 'sales' },
  { name: 'settings', schema: 'public' },
  { name: 'plain', schema: '' },
])
check(
  'schema grouping keeps every table',
  grouped.reduce((sum, [, items]) => sum + items.length, 0) === 4,
  JSON.stringify(grouped.map(([schema, items]) => `${schema}:${items.length}`)),
)
check('schema grouping sorts groups', grouped.map(([schema]) => schema).join(',') === ',public,sales', grouped.map(([schema]) => schema).join(','))
check('schema filter matches table names', tableMatches({ name: 'Orders' }, 'ord') === true)
check('schema filter matches schema names', tableMatches({ name: 'x', schema: 'Sales' }, 'sales') === true)
check('schema filter drops non-matches', tableMatches({ name: 'x', schema: 'y' }, 'zzz') === false)

// A catalogue with more tables than one reply can carry is cut, and a schema
// whose tables all fell past the cut used to vanish with them: the tree showed
// only what survived and silently agreed with the cut. The schema list has to
// outlive the truncation, so these two helpers are what carries it.
const { mergeSchemaGroups, filterSchemaGroups } = mod.__test
const merged = mergeSchemaGroups(grouped, ['public', 'sales', 'archive', 'billing'])
check(
  'schema merge: a schema with no surviving table still gets a header',
  merged.map(([schema]) => schema).join(',') === ',archive,billing,public,sales',
  merged.map(([schema]) => schema).join(','),
)
check(
  'schema merge: the empty header really is empty',
  merged.find(([schema]) => schema === 'archive')[1].length === 0,
  JSON.stringify(merged.find(([schema]) => schema === 'archive')),
)
check(
  'schema merge: no schema is listed twice',
  merged.filter(([schema]) => schema === 'sales').length === 1,
  String(merged.filter(([schema]) => schema === 'sales').length),
)
check(
  'schema filter: a truncated schema stays visible with no filter',
  filterSchemaGroups(merged, '').some(([schema]) => schema === 'archive'),
)
check(
  'schema filter: a truncated schema is found by its name',
  filterSchemaGroups(merged, 'arch').map(([schema]) => schema).join(',') === 'archive',
  filterSchemaGroups(merged, 'arch').map(([schema]) => schema).join(','),
)
check(
  'schema filter: a truncated schema is dropped when the filter names something else',
  filterSchemaGroups(merged, 'orders').every(([schema]) => schema !== 'archive'),
)
check(
  'schema filter: a table match keeps its group',
  filterSchemaGroups(merged, 'custom').map(([schema]) => schema).join(',') === 'sales',
  filterSchemaGroups(merged, 'custom').map(([schema]) => schema).join(','),
)

// The tree opens shut. A catalogue can hold hundreds of tables, so the rail's
// job on arrival is to list the schemas, not to pour every table into the panel.
// What the reader opens is remembered per source, which is the only way "next
// visit" can be true — and the state has to be the OPEN groups, not the closed
// ones: a default of "everything closed" is indistinguishable from a stored
// list of closed schemas the reader never touched.
{
  const { readSchemaOpen, writeSchemaOpen, forgetSchemaOpen } = mod.__test
  check(
    'schema tree: fold helpers are exported',
    typeof readSchemaOpen === 'function' && typeof writeSchemaOpen === 'function' && typeof forgetSchemaOpen === 'function',
  )
  check('schema tree: a source never opened has every group shut', readSchemaOpen('chinook').length === 0)
  const bag = new Map()
  globalThis.localStorage = {
    getItem: (key) => (bag.has(key) ? bag.get(key) : null),
    setItem: (key, value) => bag.set(key, String(value)),
    removeItem: (key) => bag.delete(key),
  }
  writeSchemaOpen('chinook', ['sales', 'public'])
  check('schema tree: the opened groups come back', readSchemaOpen('chinook').join(',') === 'sales,public', readSchemaOpen('chinook').join(','))
  check(
    'schema tree: a second source has its own folds',
    readSchemaOpen('other').length === 0,
    readSchemaOpen('other').join(','),
  )
  check(
    'schema tree: opening in one source leaves the other alone',
    (writeSchemaOpen('other', ['hr']), readSchemaOpen('chinook').join(',') === 'sales,public'),
  )
  writeSchemaOpen('chinook', ['sales', 'public'])
  check('schema tree: writing the same list twice does not duplicate it', JSON.stringify(readSchemaOpen('chinook')) === '["sales","public"]')
  forgetSchemaOpen('chinook')
  check('schema tree: forgetting a source closes every group it opened', readSchemaOpen('chinook').length === 0)
  check(
    'schema tree: a source with nothing open keeps no key of its own',
    JSON.stringify(readPanel().schemaOpen || {}) === '{"other":["hr"]}',
    JSON.stringify(readPanel().schemaOpen),
  )
  delete globalThis.localStorage
}

// The tree itself: a group renders its tables only while it is open, and asks
// the catalog for nothing to decide that.
const schemaFold = source.slice(source.indexOf('function SchemaView'), source.indexOf('function crumbLabel'))
check(
  'schema tree: a group is open only when it is in the remembered list',
  /const open = isOpen\(schema\)/.test(schemaFold) &&
    /'aria-expanded': open \? 'true' : 'false'/.test(schemaFold) &&
    /open \? '▾' : '▸'/.test(schemaFold),
)
check(
  'schema tree: a shut group renders no table rows',
  /open\s*\n\s*\? items\.length === 0/.test(schemaFold),
  schemaFold.slice(schemaFold.indexOf('aria-expanded'), schemaFold.indexOf('aria-expanded') + 400),
)
check(
  'schema tree: a click writes the fold state down, not just the screen',
  /const toggleGroup = \(schema\) => \{[\s\S]{0,260}writeSchemaOpen\(source\.id, next\)/.test(schemaFold),
)
check(
  'schema tree: switching source loads that source\'s folds',
  /React\.useEffect\(\(\) => \{\s*\n\s*setOpened\(readSchemaOpen\(source\.id\)\)/.test(schemaFold),
)
check(
  'schema tree: opening the page reads memory, not a default of "all open"',
  /const \[opened, setOpened\] = React\.useState\(\(\) => readSchemaOpen\(source\.id\)\)/.test(schemaFold) &&
    !/const \[collapsed, setCollapsed\] = React\.useState/.test(schemaFold),
)
check(
  'schema tree: collapse-all and expand-all are offered',
  /t\('schema\.foldAll'\)/.test(schemaFold) && /t\('schema\.unfoldAll'\)/.test(schemaFold),
)
check(
  'schema tree: a group already in the asked-for state is not the disabled one',
  /disabled: visible\.every\(\(\[schema\]\) => !isOpen\(schema\)\)/.test(schemaFold) &&
    /disabled: visible\.every\(\(\[schema\]\) => isOpen\(schema\)\)/.test(schemaFold),
)
check(
  'schema tree: expand-all only opens what the filter left on screen',
  /for \(const \[schema\] of visible\) if \(!next\.includes\(schema\)\) next\.push\(schema\)/.test(schemaFold),
)

/* The column grid narrows by a typed substring: a table with hundreds of
   columns is otherwise a wall to scroll through. The rule is one pure function
   over the column list — name or type, case folded, surrounding spaces
   dropped — and the view only has to feed it the typed text and the detail it
   already fetched. */
const { filterColumns } = mod.__test
const schemaCols = [
  { name: 'id', type: 'bigint' },
  { name: 'created_at', type: 'timestamp without time zone' },
  { name: 'amount', type: 'numeric(12,2)' },
  { name: 'account_no', type: 'character varying(32)' },
]
const colNames = (list) => list.map((item) => item.name).join(',')
check('schema filter: an empty filter shows every column', filterColumns(schemaCols, '').length === 4 && filterColumns(schemaCols, '   ').length === 4)
check(
  'schema filter: there is nothing to filter when the detail has no columns',
  filterColumns(undefined, 'x').length === 0 && filterColumns(null, '').length === 0,
)
check(
  'schema filter: a name match ignores case',
  colNames(filterColumns(schemaCols, 'ACCOUNT')) === 'account_no',
  colNames(filterColumns(schemaCols, 'ACCOUNT')),
)
check(
  'schema filter: surrounding spaces are not part of the name',
  colNames(filterColumns(schemaCols, '  amount ')) === 'amount',
  colNames(filterColumns(schemaCols, '  amount ')),
)
check(
  'schema filter: the type is searched too',
  colNames(filterColumns(schemaCols, 'TIME')) === 'created_at' && colNames(filterColumns(schemaCols, 'varying')) === 'account_no',
  colNames(filterColumns(schemaCols, 'TIME')),
)
check(
  'schema filter: no match is an empty list, not an error',
  filterColumns(schemaCols, 'zzz').length === 0,
)
check(
  'schema filter: the fetched column list is left as it was',
  schemaCols.length === 4 && colNames(schemaCols) === 'id,created_at,amount,account_no',
)
check(
  'schema filter: the page feeds the typed text and the loaded detail into that rule',
  /const \[columnFilter, setColumnFilter\] = React\.useState\(''\)/.test(schemaFold) &&
    /setColumnFilter\(''\)/.test(schemaFold) &&
    /const columnShown = detail && Array\.isArray\(detail\.columns\) \? filterColumns\(detail\.columns, columnFilter\) : \[\]/.test(schemaFold) &&
    /columnShown\.map\(/.test(schemaFold) &&
    !/detail\.columns\.map\(/.test(schemaFold.slice(schemaFold.indexOf('schema-tablegrid'))),
  schemaFold.slice(schemaFold.indexOf('columnShown') - 120, schemaFold.indexOf('columnShown') + 160),
)
check(
  'schema filter: the box is labelled, sits above the grid, and speaks both languages',
  /className: 'dbmcp-schema-colfilter'/.test(schemaFold) &&
    /t\('schema\.columnSearch'\)/.test(schemaFold) &&
    /onChange: setColumnFilter/.test(schemaFold) &&
    /t\('schema\.noColumnMatch'\)/.test(schemaFold) &&
    /'schema\.columnSearch': 'Filter columns'/.test(source) &&
    /'schema\.columnSearch': '过滤列名'/.test(source) &&
    /'schema\.noColumnMatch': '没有匹配的列。'/.test(source),
)
check(
  'schema filter: searching a second table starts empty, not with the last table\'s text',
  (() => {
    const opening = /React\.useEffect\(\(\) => \{\s*\n\s*setColumnFilter\(''\)/.exec(schemaFold)
    if (!opening) return false
    /* The clearing effect is the one that loads the picked table's detail: it
       still ends on the picked schema/table/source dependency list. */
    return /\[pickedSchema, pickedName, source\.id\]\)/.test(schemaFold.slice(opening.index, opening.index + 1200))
  })(),
)
const colFilterCss = (source.match(/\.dbmcp-schema-colfilter \{([^}]*)\}/) || [])[1] || ''
check(
  'schema filter: the box is narrow enough to read as a filter, not a form field',
  /max-width: 240px/.test(colFilterCss) && /margin-top: 8px/.test(colFilterCss),
  colFilterCss,
)

// A deleted source cannot come back, so its fold state must not outlive it and
// reopen a group of whatever takes the id next.
check(
  'schema tree: deleting a source drops its folds',
  /forgetSchemaOpen\(source\.id\)/.test(source) && /if \(action === 'delete'\) for \(const id of selected\) forgetSchemaOpen\(id\)/.test(source),
)

// The scene page offers join candidates from column names and types only — it
// never reads rows. These four cases are the whole contract a reader relies on.
const { foldName, columnFamily, typesJoin, linkCandidates } = mod.__test
const col = (name, type) => ({ name, type })
check('scene join: a column family is read from the type', columnFamily('character varying(16)') === 'text' && columnFamily('numeric(12,2)') === 'number' && columnFamily('') === 'any')
check(
  'scene join: a name matches across case and spelling',
  linkCandidates([col('Order_No', 'varchar(16)')], [{ table: 'payment', columns: [col('order_no', 'character varying(16)')] }]).length === 1,
)
check(
  'scene join: a type mismatch is never suggested',
  linkCandidates([col('order_no', 'varchar(16)')], [{ table: 'payment', columns: [col('order_no', 'integer')] }]).length === 0,
)
check(
  'scene join: no shared name means no candidate',
  linkCandidates([col('id', 'integer')], [{ table: 'payment', columns: [col('order_no', 'varchar(16)')] }]).length === 0,
)
check(
  'scene join: more than five candidates are cut to five',
  linkCandidates(
    Array.from({ length: 8 }, (_, index) => col(`k${index}`, 'varchar(16)')),
    [{ table: 'other', columns: Array.from({ length: 8 }, (_, index) => col(`K${index}`, 'text')) }],
  ).length === 5,
)
// `id` / `created_at` are on nearly every table: matching them would suggest a
// join between unrelated rows. A prefixed business key stays eligible.
const generic = ['id', 'code', 'name', 'status', 'type', 'created_at', 'updated_at']
for (const name of generic) {
  check(
    `scene join: generic column ${name} is not a candidate`,
    linkCandidates([col(name, 'varchar(32)')], [{ table: 'other', columns: [col(name.toUpperCase(), 'text')] }]).length === 0,
  )
}
check(
  'scene join: a prefixed business key is still a candidate',
  linkCandidates([col('order_id', 'integer')], [{ table: 'other', columns: [col('ORDER_ID', 'bigint')] }]).length === 1,
)
check('scene join: the folded name is case-insensitive', foldName(' Order_NO ') === 'order_no')

// A row carries several status words and exactly one control. The control is a
// track switch, because a bordered pill with "read-only" on it read as one more
// label: nothing told the pointer where it could press until hover.
const { Switch } = mod.__test
const offSwitch = Switch({ t, checked: false, label: 'read-only', onChange: () => {} })
check(
  'row switch: off is announced as a switch',
  offSwitch.props.role === 'switch' && offSwitch.props['aria-checked'] === 'false',
  JSON.stringify([offSwitch.props.role, offSwitch.props['aria-checked']]),
)
check(
  'row switch: it is a button, not a pill',
  offSwitch.type === 'button' && !String(offSwitch.props.className).includes('dbmcp-pill'),
  String(offSwitch.props.className),
)
check(
  'row switch: the track and the knob are drawn',
  collect(offSwitch, (node) => node.props.className === 'dbmcp-switch-track').length === 1 &&
    collect(offSwitch, (node) => node.props.className === 'dbmcp-switch-knob').length === 1,
)
check(
  'row switch: the state word stays beside it',
  texts(offSwitch).join('') === 'read-only',
  texts(offSwitch).join(''),
)

const onSwitch = Switch({ t, checked: true, label: 'writable', onChange: () => {} })
check(
  'row switch: on carries the is-on class',
  String(onSwitch.props.className).includes('is-on') && onSwitch.props['aria-checked'] === 'true',
  String(onSwitch.props.className),
)

const clicks = []
Switch({ t, checked: false, label: 'read-only', onChange: (next) => clicks.push(next) }).props.onClick({
  stopPropagation: () => {},
})
Switch({ t, checked: true, label: 'writable', onChange: (next) => clicks.push(next) }).props.onClick({
  stopPropagation: () => {},
})
check('row switch: clicking asks for the opposite state', clicks.join(',') === 'true,false', clicks.join(','))

const frozen = []
Switch({ t, checked: false, disabled: true, onChange: (next) => frozen.push(next) }).props.onClick({
  stopPropagation: () => {},
})
check('row switch: a disabled switch ignores clicks', frozen.length === 0 && String(Switch({ t, checked: false, disabled: true }).props.disabled) === 'true')

// Style assertions: the track has to be visibly a switch, and the state words
// must not keep the bordered-pill look that made them read as buttons.
check(
  'row switch: the knob slides the width of the track',
  /\.dbmcp-switch\.is-on \.dbmcp-switch-knob \{[^}]*transform: translateX\(16px\)/.test(source),
)
check(
  'row switch: a keyboard focus ring lands on the track',
  /\.dbmcp-switch:focus-visible \.dbmcp-switch-track \{[^}]*outline: 2px solid/.test(source),
)
check(
  'row switch: the track is a 36x20 capsule',
  /\.dbmcp-switch-track \{[^}]*width: 36px[^}]*height: 20px/.test(source),
)
check(
  'row switch: the on-track is ink, not the brand colour',
  /\.dbmcp-switch\.is-on \.dbmcp-switch-track \{[^}]*background: var\(--dsw-alias-label-primary\)/.test(source),
)
check(
  'row notes: state words are frameless text',
  /\.dbmcp-note \{[^}]*border: 0/.test(source) || !/\.dbmcp-note \{[^}]*border: 1px/.test(source),
)
check('row pills: no clickable pill rule is left', !/button\.dbmcp-pill \{/.test(source))

// The switch is checked for "writable" while the API takes a `readOnly` flag,
// so the value POSTed is the opposite of the stored one. 0.9.9 shipped the
// un-inverted value and the switch became a no-op ("可写切换不了").
const { nextReadOnly } = mod.__test
check(
  'row switch: clicking a read-only source asks to unlock it',
  nextReadOnly({ readOnly: true }) === false,
  String(nextReadOnly({ readOnly: true })),
)
check(
  'row switch: clicking a writable source asks to lock it',
  nextReadOnly({ readOnly: false }) === true,
  String(nextReadOnly({ readOnly: false })),
)
check(
  'row switch: a source with no flag counts as read-only',
  nextReadOnly({}) === false,
  String(nextReadOnly({})),
)

// A 2px underline under one of eight same-coloured words was too weak a signal
// for "this is the page you are on", so the active tab fills in as well.
const tabRule = source.slice(source.indexOf('      .dbmcp-tab {'), source.indexOf('      .dbmcp-sub {'))
check(
  'panel tabs: the active tab is filled, not just underlined',
  /\.dbmcp-tab\.is-active \{[^}]*background: color-mix\(in srgb, var\(--dsw-alias-brand-primary\)/.test(tabRule),
)
check(
  'panel tabs: the active tab takes brand ink and weight',
  /\.dbmcp-tab\.is-active \{[^}]*color: color-mix\(in srgb, var\(--dsw-alias-brand-primary\) 55%, var\(--dsw-alias-label-primary\)\)[^}]*font-weight: 600/.test(tabRule),
)
check('panel tabs: the old underline is gone', !/\.dbmcp-tab \{[^}]*border-bottom: 2px solid transparent/.test(tabRule))
check(
  'panel tabs: hovering a tab tints it without borrowing the active fill',
  /\.dbmcp-tab:hover:not\(\.is-active\) \{[^}]*background: color-mix\(in srgb, var\(--dsw-alias-label-primary\) 6%/.test(
    tabRule,
  ),
)
// Scrolling sideways hid the last tab instead of clipping it, and a partly
// scrolled strip cut the active pill in half. The row wraps so nothing is lost.
const tabsRule = source.slice(source.indexOf('      .dbmcp-tabs {'), source.indexOf('      .dbmcp-tab {'))
check('panel tabs: the row wraps instead of scrolling', /flex-wrap: wrap/.test(tabsRule), tabsRule.slice(0, 80))
check('panel tabs: nothing can scroll out of view', !/overflow-x: auto/.test(tabsRule))
check(
  'panel tabs: the pills keep a gap so two fills never touch',
  /gap: 6px 8px/.test(tabsRule),
  (tabsRule.match(/gap: [^;]+/) || [''])[0],
)
// The first tab used to zero its left padding so its word lined up with the
// heading — correct while the active state was a bare underline, wrong once that
// word sat inside a filled pill, where it jammed the text against a square edge.
// It was then pulled left by one padding, which moved the word onto the axis but
// hung the pill's fill 11px outside every other box on the page. The box aligns
// now; the word keeps its inset.
check(
  'panel tabs: the first pill box sits on the page axis',
  /\.dbmcp-tab:first-child \{[^}]*margin-left: 0/.test(tabRule) &&
    !/\.dbmcp-tab:first-child \{[^}]*padding-left: 0/.test(tabRule),
  (tabRule.match(/\.dbmcp-tab:first-child \{[^}]*\}/) || [''])[0].replace(/\s+/g, ' '),
)

// The audit statement is the payload of a row, not a caption beside the facts.
// These three keep it that way: its own surface, ink text, and a rule down the
// left edge that turns red when the call failed.
const auditSqlRule = source.slice(source.indexOf('      .dbmcp-audit-sql {'), source.indexOf('      .dbmcp-schema-wrap {'))
check('audit sql: it gets its own recessed block', /background: var\(--dbmcp-recess, var\(--dsw-alias-bg-base\)\)/.test(auditSqlRule), auditSqlRule.slice(0, 120))
check('audit sql: it reads as primary ink, not a hint', /color: var\(--dsw-alias-label-primary\)/.test(auditSqlRule))
check('audit sql: a brand rule marks the left edge', /border-left: 3px solid color-mix\(in srgb, var\(--dsw-alias-brand-primary\)/.test(auditSqlRule))
check('audit sql: a failed call turns that rule red', /\.is-error \{[^}]*border-left-color: color-mix\(in srgb, var\(--dsw-alias-state-error-primary\)/.test(auditSqlRule))

// The search box is a layout, not a second input skin: it reuses `.dbmcp-input`
// and only says how much room it takes.
const auditSearchRule = source.slice(source.indexOf('      .dbmcp-audit-search {'), source.indexOf('      .dbmcp-audit-client-filter {'))
check('audit search: it grows into the free width', /flex: 1 1 220px/.test(auditSearchRule) && /min-width: 0/.test(auditSearchRule), auditSearchRule.slice(0, 120))
check('audit search: it borrows the panel input, it does not restyle one', !/border:/.test(auditSearchRule) && !/background:/.test(auditSearchRule))
check('audit search: the toolbar wraps instead of overflowing', /\.dbmcp-audit-toolbar \{/.test(source) && /flex-wrap: wrap/.test(source.slice(source.indexOf('      .dbmcp-audit-toolbar {'), source.indexOf('      .dbmcp-audit-client-filter {'))))

// A shared endpoint is reached by the agent, the panel and outside clients, so a
// row has to say which one called. The caller rides beside the tool name and is
// quieter than it — the tool is what you scan, the caller is what you check after.
const auditClientRule = source.slice(source.indexOf('      .dbmcp-audit-client {'), source.indexOf('      .dbmcp-audit-ok {'))
check('audit caller: it renders beside the tool', /dbmcp-audit-client/.test(source) && /entry\.client/.test(source))
check('audit caller: it is quieter than the tool pill', /color: var\(--dsw-alias-label-secondary\)/.test(auditClientRule), auditClientRule.slice(0, 120))
check('audit caller: a long client name is cut, not wrapped', /text-overflow: ellipsis/.test(auditClientRule) && /white-space: nowrap/.test(auditClientRule))
check('audit caller: the meaning is on hover', /audit\.clientHint/.test(source))

// The log holds more than a page, so the card asks the Host for one window at a
// time and walks it: every page replaces the one before, and the numbered strip
// says where the reader is. The page size is state, not a module constant, so
// the reader can put more rows on a page — the offset then follows the size
// rather than the other way round.
check('audit paging: the page size is state, defaulting to 12', /const AUDIT_PAGE_DEFAULT = 12/.test(source) && /const AUDIT_PAGE_SIZES = \[12, 25, 50, 100\]/.test(source) && /limit: AUDIT_PAGE_DEFAULT/.test(source))
check('audit paging: the Host decides the size actually used', /const auditPerPage = Math\.max\(1, Math\.min\(200, Math\.floor\(Number\(audit\.limit\) \|\| AUDIT_PAGE_DEFAULT\)\)\)/.test(source))
check('audit paging: the page count follows the size on screen', /const auditPages = Math\.max\(1, Math\.ceil\(audit\.matched \/ auditPerPage\)\)/.test(source) && /const auditPage = Math\.min\(auditPages, Math\.floor\(audit\.offset \/ auditPerPage\) \+ 1\)/.test(source))
check('audit paging: next stops at the last page', /const auditHasNext = auditPage < auditPages/.test(source))
check('audit paging: previous stops at the first', /const auditHasPrev = auditPage > 1/.test(source))
check('audit paging: every jump goes through one clamped helper', /const auditGo = React\.useCallback\(\(page\) => \{/.test(source) && /Math\.max\(1, Math\.min\(auditPages, Math\.floor\(Number\(page\) \|\| 1\)\)\)/.test(source) && /void loadAudit\(\{ offset: \(target - 1\) \* auditPerPage \}\)/.test(source))
check('audit paging: a page is fetched by offset, bounded by the limit asked for', /const limit = Math\.max\(1, Math\.min\(200, Math\.floor\(Number\(next\.limit\) \|\| AUDIT_PAGE_DEFAULT\)\)\)/.test(source) && /params\.set\('offset', String\(offset\)\)/.test(source) && /params\.set\('limit', String\(limit\)\)/.test(source))
check('audit paging: the request builder omits an empty filter', /if \(state\.query\) params\.set\('query', state\.query\)/.test(source) && /if \(state\.outcome\) params\.set\('outcome', state\.outcome\)/.test(source) && /if \(state\.client\) params\.set\('client', state\.client\)/.test(source))

// The search box is the point of the feature: it reaches the whole file, it
// settles before it asks, and it says how much of the log matched.
check('audit search: the card carries a search box', /className: 'dbmcp-input dbmcp-audit-search'/.test(source) && /placeholder: t\('audit\.search'\)/.test(source))
check('audit search: typing settles before it asks', /const AUDIT_SEARCH_DEBOUNCE = 250/.test(source) && /const handle = setTimeout\(/.test(source) && /clearTimeout\(handle\)/.test(source) && source.slice(source.indexOf('const handle = setTimeout('), source.indexOf('}, AUDIT_SEARCH_DEBOUNCE)')).includes('auditSearch'))
check('audit search: a settled term goes to the first page', /const settled = auditSearch\.trim\(\)/.test(source) && /settled === auditQuery\.query/.test(source) && /loadAudit\(\{ query: settled, offset: 0 \}\)/.test(source))
check('audit search: the meaning is on hover', /audit\.searchHint/.test(source))
check('audit search: it reports how much of the log matched', /audit\.matched/.test(source) && /audit\.pageTotal/.test(source))
check('audit search: an empty box sends no query', /if \(state\.query\) params\.set\('query', state\.query\)/.test(source))
check('audit search: the term is cleared through the same builder', /setAuditSearch\(''\)[\s\S]{0,120}loadAudit\(\{ query: ''/.test(source))

// The log keeps growing while the panel is open, so the card carries a refresh
// that re-reads the page on screen — without a full reload, and without landing
// on a page that retention has deleted since the last read.
check('audit refresh: the card has a refresh action wired to a handler', /title: t\('audit\.title'\)/.test(source) && /onClick: refreshAudit/.test(source))
check('audit refresh: it re-reads the page on screen, snapping to the last one that exists', /const refreshAudit = React\.useCallback/.test(source) && /const lastStart = Math\.max\(0, \(auditPages - 1\) \* auditPerPage\)/.test(source) && /void loadAudit\(\{ offset: Math\.min\(audit\.offset, lastStart\) \}\)/.test(source))
check('audit refresh: the button reports the busy state', /disabled: auditBusy,\s*onClick: refreshAudit/.test(source))

// The strip is the numbered one a reader already knows: a page number is a
// button, the page on screen is a filled label that cannot be clicked, an
// ellipsis jumps five pages, and the two ends stop rather than wrap.
check('audit pager: the strip is drawn from the page list', /auditPageItems\(auditPage, auditPages\)\.map\(/.test(source))
check('audit pager: an empty log draws no pager', /audit\.matched > 0[\s\S]{0,40}?h\(AuditPager, \{/.test(source))
check('audit pager: the size selector sends the first page', /onChange: \(event\) => \{ void loadAudit\(\{ limit: Number\(event\.target\.value\), offset: 0 \}\) \}/.test(source))
check('audit pager: the jump box clamps and ignores an empty one', /const commitAuditJump = /.test(source) && /if \(!raw\) return/.test(source) && /auditGo\(target\)/.test(source))
check('audit pager: an ellipsis jumps five pages, both ways', /const auditJumpGap = React\.useCallback/.test(source) && /auditGo\(auditPage \+ \(Number\(direction\) \|\| 1\) \* 5\)/.test(source))

// A chosen page size has to outlive the request that is still in flight. The
// size was once recorded only when its answer came back, so picking 50 and then
// clicking a filter in that window re-sent 12 and silently reverted the choice.
// The ref write therefore has to come before the ticket, i.e. before the fetch.
check('audit pager: the page size is remembered before the request leaves', /auditQueryRef\.current = \{ \.\.\.auditQueryRef\.current, limit \}[\s\S]{0,600}?const ticket = auditSeq\.current \+ 1/.test(source))
check('audit pager: the answered size is clamped like the requested one', /limit: Math\.max\(1, Math\.min\(200, Math\.floor\(Number\(payload\.limit\)/.test(source))
// The select shows what the reader picked, not the size whose answer is still
// out: bound to the answered value it would visibly snap back mid-load.
check('audit pager: the size selector shows the chosen size while loading', /value: String\(auditQuery\.limit\)/.test(source))

// A read failure used to look exactly like an empty log; the rotated file used
// to make older calls vanish with no trace. Both now have their own line in the
// card, and the audit file is read only when its tab is opened.
check('audit errors: the payload error and rotated file survive into the card', /error: payload\.error \|\| null/.test(source) && /rotated: payload\.rotated \|\| null/.test(source) && /audit\.error/.test(source) && /audit\.rotated/.test(source))

// Reading every segment means the card can say how much history it searched,
// and must say when the read hit its cap instead of quietly showing less.
check('audit history: the card counts the segments it searched', /audit\.segments\.length/.test(source) && /fmt\(t\('audit\.segments'\)/.test(source))
check('audit history: a truncated read is reported, not hidden', /audit\.segmentsTruncated/.test(source) && /audit\.truncated/.test(source))
check('audit history: the state starts with the new fields, so the first render can read them', /segments: \[\], segmentsTruncated: false/.test(source))
check('audit retention: the setting is on the panel, not only in JSON', /auditRetentionSegments/.test(source) && /audit\.retention/.test(source))
check('audit errors: a failed request is shown, not swallowed', /setAudit\(\(current\) => \(\{ \.\.\.current, error:/.test(source))
// The audit log is read only when its tab is opened, so the /health callback
// that runs on every page load must not touch the audit route at all. The body
// is bounded at its own closing `}, [])`: a fixed-size window reaches past the
// callback into the audit code that legitimately follows it, which made a
// window-based check pass or fail for reasons unrelated to the claim.
const loadStart = source.indexOf('const load = React.useCallback(async () => {')
const loadBody = loadStart === -1 ? '' : source.slice(loadStart, source.indexOf('}, [])', loadStart) + 6)
check('audit lazy load: the health callback never reads the audit file', loadBody.length > 0 && !/loadAudit|\/audit/.test(loadBody), loadBody.slice(0, 60))
check('audit lazy load: entering the tab reads the first page', /tab === 'audit' && !auditLoaded/.test(source) && /void loadAudit\(\{ offset: 0 \}\)/.test(source))

// A slow answer must never overwrite a newer one: the panel counts its requests
// and drops an answer whose number is no longer the latest.
check('audit race: every request takes a number', /const auditSeq = React\.useRef\(0\)/.test(source) && /const ticket = auditSeq\.current \+ 1[\s\S]{0,80}auditSeq\.current = ticket/.test(source))
check('audit race: a stale answer is dropped', /if \(ticket !== auditSeq\.current\) return/.test(source))
check('audit paging: every page replaces the one before', /const page = payload\.entries \|\| \[\]/.test(source) && /entries: page,/.test(source) && !/\[\.\.\.current\.entries, \.\.\.page\]/.test(source))

// The connection deadline and the retry pause decide whether a tool answers at
// all, so their card belongs on the Tools page beside the other settings that
// apply to every call — not on Share under a "catalog refresh" heading. The save
// has to be announced where the reader is looking: the Share page's banner is
// only drawn on that tab, so a card moved without its notice would save silently.
check('catalog limits: the card is mounted on the Tools page', /tab !== 'tools' \? null : renderCatalogLimits\(\)/.test(source))
check('catalog limits: it is no longer mounted on Share', !/tab !== 'share' \? null : renderCatalogLimits\(\)/.test(source))
check('catalog limits: a save is announced where the reader can see it', /setNotice\(\{ message: t\('catalog\.saved'\), isError: false \}\)/.test(source) && !/setShareNotice\(t\('catalog\.saved'\)\)/.test(source))
check('catalog limits: the rules still come from the host, bounds included', /const CATALOG_RULES = catalogRulesFrom\(tools\)/.test(source) && /CATALOG_RULES\.map\(\(rule\)/.test(source) && /min: rule\.min/.test(source))

// The five numbers moved to the Tools page, so the Share page's refresh line
// must stop promising controls "below" it — there are none. Both sentences are
// held here because i18n parity compares keys, not values: a fix applied to one
// language and not the other passes every existing check.
const shareLimitsCopy = (block) => (block.match(/'share\.refreshLimits':\s*'([^']*)'/) || [])[1] || ''
const enDict = source.slice(source.indexOf('en: {'), source.indexOf('zh: {'))
const zhDict = source.slice(source.indexOf('zh: {'), source.indexOf('\n      },', source.indexOf('zh: {')))
check(
  'catalog limits: the Share line points at the Tools page instead of at nothing',
  /Tools page/.test(shareLimitsCopy(enDict)) &&
    /工具/.test(shareLimitsCopy(zhDict)) &&
    !/change them below/i.test(shareLimitsCopy(enDict)) &&
    !/可在下方调整/.test(shareLimitsCopy(zhDict)),
)
check(
  'catalog limits: the Share line still reports both budgets',
  /\{perTable\}/.test(shareLimitsCopy(enDict)) &&
    /\{total\}/.test(shareLimitsCopy(enDict)) &&
    /\{perTable\}/.test(shareLimitsCopy(zhDict)) &&
    /\{total\}/.test(shareLimitsCopy(zhDict)),
)

// A failed call is the one you came looking for: filter for it and tint the
// whole row. Slow calls colour their duration without hiding the other facts.
// Filters are applied by the Host, so they cover the whole file and not just
// the page that happens to be in memory.
check('audit filter: all/failed/ok are request filters', /const auditFilters = \[/.test(source) && /\{ id: 'failed', label: t\('audit\.filter\.failed'\) \}/.test(source) && /setAuditQuery\(\(current\) => \(\{ \.\.\.current, outcome: filter\.id \}\)\)/.test(source))
check('audit filter: an empty result has its own message', /audit\.filterEmpty/.test(source))
check('audit filter: the outcome rides on the request', /params\.set\('outcome', state\.outcome\)/.test(source))

// The dropdown is built from the Host's answer, not from the page in memory:
// picking one caller would otherwise hide every other one from the menu.
check('audit client filter: options come from the Host, not the page', /const auditClients = audit\.clients/.test(source) && /auditClients\.map\(\(client\)/.test(source))
check('audit client filter: a stale selection falls back to all', /clientFilterValue = auditQuery\.client && auditClients\.includes\(auditQuery\.client\) \? auditQuery\.client : ''/.test(source))
// Falling back in the label alone would lie: the select would read "all" while
// the request still carried the caller nobody offers, so the card said 0 of 0
// with a menu that promised everything. The selection leaves the request too.
check('audit client filter: a stale selection leaves the request, not just the label', /if \(!chosen \|\| !Array\.isArray\(audit\.clients\) \|\| audit\.clients\.includes\(chosen\)\) return/.test(source) && /void loadAudit\(\{ client: '', offset: 0 \}\)/.test(source))
check('audit client filter: the select is wired to a handler', /dbmcp-audit-client-filter/.test(source) && /setAuditQuery\(\(current\) => \(\{ \.\.\.current, client: event\.target\.value/.test(source))
// `?` is the Host's label for a line with no recorded caller. It has to stay a
// usable option, but the visible text says what it means instead of showing a
// bare question mark; the value keeps the token the filter compares.
check(
  'audit client filter: the unnamed bucket reads as words, keeps the ? value',
  /client === '\?' \? t\('audit\.clientUnnamed'\) : client/.test(source) &&
    /h\('option', \{ key: client, value: client \}/.test(source),
)
check('audit client filter: a row with no caller says so instead of ?', /entry\.client \|\| t\('audit\.clientUnnamed'\)/.test(source))
check('audit errors: a failed row is tinted as a whole', /entry\.ok \? null : 'is-error'/.test(source) && /\.dbmcp-audit\.is-error \{/.test(source))
check('audit slow: over 500ms is yellow, over 1s is red', /Number\(entry\.ms \|\| 0\) > 1000 \? 'is-very-slow' : Number\(entry\.ms \|\| 0\) > 500 \? 'is-slow'/.test(source) && /\.dbmcp-audit\.is-slow \.dbmcp-audit-ms/.test(source) && /\.dbmcp-audit\.is-very-slow \.dbmcp-audit-ms/.test(source))

// A failure's code is the one fact that tells "the server was not running"
// apart from "your statement was wrong". It is already searchable; showing it
// turns the tab into something you read instead of something you query. A line
// without a code must render nothing — not an empty span, not `undefined`.
check('audit code: a coded failure names its code beside the outcome', /typeof entry\.code === 'string' && entry\.code\.trim\(\)/.test(source) && /className: 'dbmcp-hint dbmcp-audit-code', title: codeText\(t, entry\.code\.trim\(\)\)/.test(source))

// The share tab exports the whole graph + scenes as one JSON bundle and imports
// it back through a preview/confirm two-step; an import can be undone by id.
check('share: the tab renders a single card driven by share state', /const renderShare = \(\) =>/.test(source) && /tab !== 'share' \? null : renderShare\(\)/.test(source))
check('share: export downloads the bundle through the host CLI route', /apiGet\(`\/bundle\/export\?datasource=\$\{encodeURIComponent\(shareTarget\)\}`\)/.test(source) && /createObjectURL/.test(source))
check('share: import is a two-step preview then confirm', /apiPost\('\/bundle\/preview', \{/.test(source) && /respectStatus: shareRespectStatus/.test(source) && /apiPost\('\/bundle\/import', \{/.test(source) && /expectedRevision: sharePlan\(sharePreview\)\.revision/.test(source))
check(
  'share: the plan is unwrapped from the envelope, not read off its top level',
  /const sharePlan = \(data\) =>/.test(source) &&
    /\.\.\.\(inner \|\| \{\}\),/.test(source) &&
    /\.\.\.\(applied \|\| \{\}\)/.test(source) &&
    !/sharePreview\.(conflicts|stale|downgraded|catalogSavedAt|catalogSchema|catalogHint|importId|fingerprint)\b/.test(source),
)
check(
  'share: a bundle is chosen as a file — there is no paste box to fall back on',
  /h\('input', \{\s*[\s\S]{0,200}type: 'file'/.test(source) &&
    /accept: 'application\/json,\.json'/.test(source) &&
    /bundleFileRef\.current\.click\(\)/.test(source) &&
    /await file\.text\(\)/.test(source) &&
    /setShareBundle\(text\)/.test(source) &&
    // The import area is the picker and nothing else: no textarea, no
    // placeholder for one. A box that takes pasted JSON held a second entry
    // point for the same state and made the card read as a JSON editor.
    !/h\('textarea'[\s\S]{0,400}?dbmcp-bundle-text/.test(source) &&
    !/dbmcp-bundle-text/.test(source) &&
    !/share\.importPlaceholder/.test(source),
)
check(
  'share: choosing a file keeps the path a picked bundle takes',
  /const pickBundleFile = async \(file\) =>/.test(source) &&
    /bundleFileRef\.current\.click\(\)/.test(source) &&
    // The picker must not bypass the preview/confirm two-step.
    !/pickBundleFile[\s\S]{0,400}apiPost\('\/bundle\/import'/.test(source) &&
    // One bundle in, one state: choosing a file replaces the previous bundle
    // outright, because a typed edit can no longer exist.
    /setShareBundle\(text\)/.test(source),
)
check(
  'share: a file that cannot be read says so instead of clearing the error',
  /type: 'file'/.test(source) &&
    /setShareError\(fmt\(t\('share\.fileUnreadable'\), \{ name: file\.name \|\| '—' \}\)\)/.test(source) &&
    /setShareFile\(''\)/.test(source),
)
check('share: the preview names conflicts and stale keys before applying', /plan\.conflicts/.test(source) && /plan\.stale/.test(source) && /plan\.importId/.test(source))
check('share: an import can be undone by its importId', /apiPost\('\/bundle\/undo', \{ datasource: shareTarget, importId: shareLastImport \}\)/.test(source))
check('share: status mode toggles between original status and all pending', /share\.statusOriginal/.test(source) && /share\.statusPendingAll/.test(source) && /setShareRespectStatus\(event\.target\.value !== 'pending'\)/.test(source))
check('share: a preview with no catalog or downgrades says why', /plan\.catalogHint/.test(source) && /t\('share\.noCatalog'\)/.test(source) && /plan\.downgraded/.test(source) && /share\.reason\./.test(source))
check('share: a stale preview is reported and cleared', /stale_preview/.test(source) && /setShareNotice\(t\('share\.stalePreview'\)\)/.test(source))
// The directory is a cache, not a fact: a person refreshes it explicitly (the
// only action that opens a connection), and a preview says how old it is.
check('share: refreshing the directory is a person-triggered CLI call', /apiPost\('\/bundle\/refresh-catalog', \{\s*datasource: shareTarget/.test(source) && /share\.refreshCatalog/.test(source))
check('share: the preview says how old the cached directory is', /plan\.catalogSavedAt/.test(source) && /t\('share\.catalogAge'\)/.test(source) && /share\.staleCatalog/.test(source))
check('share: a stale cache is a listed downgrade reason', /stale_cache:/.test(source) && /t\('share\.reason\.stale_cache'\)/.test(source))

// The datasource list is a sibling of the graph bundle: its own file, its own
// fingerprint and its own preview/confirm state. It must not ride on the graph
// preview — a graph bundle has no idea what a connection setting is.
check('datasource share: a second card lives on the Share tab', /const renderDatasourceShare = \(\) =>/.test(source) && /tab !== 'share' \? null : renderDatasourceShare\(\)/.test(source))
// The export carries the passwords in the clear, so there is no passphrase to
// put in a body any more: the switch says so and the file is what it says.
check('datasource share: export asks for a plaintext file and saves what comes back', /apiPost\('\/datasources\/export', \{[\s\S]{0,160}?plaintext: true/.test(source) && !/passphrase: dsPassphrase/.test(source) && /db-mcp-datasources-\$\{Date\.now\(\)\}\.json/.test(source))
// The export carries only what was ticked. An untick sends an empty list,
// which the host reads as "the whole registry" — the behaviour from before the
// picker existed, so a reader who wants everything never has to tick a box.
check('datasource share: a tick narrows the export to what was picked', /const \[dsPicked, setDsPicked\] = React\.useState\(\[\]\)/.test(source) && /const wanted = dsPicked\.filter\(\(id\) => sources\.some/.test(source) && /ids: wanted/.test(source) && /dsshare\.pickCount/.test(source))
check('datasource share: a chosen file is previewed before import', /apiPost\('\/datasources\/bundle\/preview', \{/.test(source) && /apiPost\('\/datasources\/bundle\/import', \{/.test(source) && /fingerprint: dsPreview && dsPreview\.fingerprint/.test(source))
check('datasource share: the preview reports new, updated and unchanged', /dsshare\.previewCounts/.test(source) && /dsPreview\.plan && dsPreview\.plan\.new/.test(source))
check('datasource share: a password hint is shown when the file expects one', /dsshare\.needsPassword/.test(source) && /data\.needsPassword \|\| \[\]/.test(source))
check('datasource share: a password that came with the file is reported as saved', /dsshare\.savedPassword/.test(source) && /data\.withPassword \|\| \[\]/.test(source))
check('datasource share: the preview marks a password the file carries', /dsshare\.hasPassword/.test(source) && /source\.hasPassword \?/.test(source))
// No passphrase box is left on the page: the export always carries the
// passwords in the clear, so a field that seals them would be a lie. A file
// sealed by an older version still reports that it is locked rather than
// pretending it is empty, and that state stays on screen.
check('datasource share: no passphrase field is left, and a locked file still says so', !/dsPassphrase/.test(source) && !/dsshare\.passphrase/.test(source) && /dsPreview\.sealed\s*\?/.test(source) && /t\('dsshare\.opened'\)/.test(source) && /t\('dsshare\.noVault'\)/.test(source) && /t\('dsshare\.plainSecrets'\)/.test(source))
// The picker narrows to what the search shows: "tick all" and "tick none" act on
// the visible rows, so a reader who filtered to three of twenty ticks three.
check('datasource share: the picker searches and ticks only what it shows', /const dsShown = sources\.filter\(\(source\) => pickMatches\(source, dsQuery\)\)/.test(source) && /dsShownIds\.filter\(\(id\) => !prev\.includes\(id\)\)/.test(source) && /prev\.filter\(\(id\) => !dsShownIds\.includes\(id\)\)/.test(source) && /dsshare\.pickFindEmpty/.test(source) && /const dsSections = sourceGroupSections\(dsShown, sourceGroupNames\(dsShown, \[\]\), true\)/.test(source) && /const toggleDsGroup = \(items\) =>/.test(source) && /allTicked\s*\?\s*prev\.filter\(\(id\) => !ids\.includes\(id\)\)/.test(source))
check('datasource share: the picker reuses the grouped card list and shared group state', /const renderDatasourceShare = \(\) =>/.test(source) && /h\(SourceGroupList, \{[\s\S]{0,240}sections: dsSections,[\s\S]{0,240}collapsed,[\s\S]{0,120}onToggleGroup: toggleFolded,[\s\S]{0,240}renderItem: \(source\) =>/.test(source) && /renderItem\(source, \{[\s\S]{0,180}ticked: dsPickValid,[\s\S]{0,120}busy: dsBusy,[\s\S]{0,120}onToggle: toggleDsPick/.test(source) && /headerClassName: 'dbmcp-group-head dbmcp-pick-group-head'[\s\S]{0,120}groupTools: sourceGroupTools/.test(source))
// A page of its own is a button, not a link: it asks the host to start one and
// only then has an address. The docs anchor stays the one anchor up here.
check('masthead: a Web UI button starts the standalone page, left of the status pill', /className: 'dbmcp-docs dbmcp-webui'/.test(source) && /apiPost\('\/ui\/start'/.test(source) && /standalone\s*\?\s*null/.test(source) && /t\('header\.webUi'\)/.test(source))
// It wears .dbmcp-docs so it matches the docs link, but a <button> brings the
// platform's chrome: unstyled it drew as a grey box with a 2px outset bevel
// beside a link with no fill. The reset is what makes the two line up.
check('masthead: the Web UI button is reset to the docs link\'s plain-ink look', /\.dbmcp-webui\s*\{[^}]*appearance:\s*none/.test(source) && /\.dbmcp-webui\s*\{[^}]*border:\s*0/.test(source) && /\.dbmcp-webui\s*\{[^}]*background:\s*none/.test(source))
// Refresh page is the one masthead action for re-reading state: a plain browser
// reload that works inside DSH and standalone, with no Host call and no
// interrupted database work. It replaces Restart plugin as the final action.
const refreshButtonAt = appSource.indexOf("className: 'dbmcp-docs dbmcp-webui dbmcp-refresh'")
const webUiButtonAt = appSource.indexOf("className: 'dbmcp-docs dbmcp-webui'")
const firstStatusPillAt = refreshButtonAt > 0 ? appSource.indexOf("className: 'dbmcp-pill'", refreshButtonAt) : -1
const refreshButtonStart = refreshButtonAt > 0 ? appSource.lastIndexOf('h(', refreshButtonAt) : -1
const refreshButtonSource = refreshButtonStart > 0 && refreshButtonAt > 0 ? appSource.slice(refreshButtonStart, refreshButtonAt + 320) : ''
check('masthead: Refresh page is a plain reload available inside DSH and standalone', refreshButtonAt > 0 && !/standalone\s*\?\s*null\s*:\s*h\(/.test(refreshButtonSource) && /title: t\('header\.refreshHint'\)/.test(refreshButtonSource) && /onClick: \(\) => window\.location\.reload\(\)/.test(refreshButtonSource) && /t\('header\.refreshPage'\)/.test(refreshButtonSource) && !/apiPost/.test(refreshButtonSource))
check('masthead: Refresh page sits right of Web UI as the last action before the status pills', refreshButtonAt > 0 && webUiButtonAt > 0 && firstStatusPillAt > 0 && refreshButtonAt > webUiButtonAt && refreshButtonAt < firstStatusPillAt && /standalone\s*\n\s*\?\s*null\s*\n\s*:\s*h\([\s\S]{0,180}?className: 'dbmcp-docs dbmcp-webui'/.test(appSource))
check('masthead: Restart plugin is gone; only Refresh page remains', !/restartPlugin|pluginBusy|pluginError|dbmcp-restart|header\.restart/.test(source + appSource + styleSource) && !/apiPost\('\/reload'/.test(appSource))
// A bundle refusal puts its code beside the message, not inside it, so the
// sentence can be translated while the backend's English stays as the detail.
check('datasource share: a bundle refusal is translated by its code', /code: \(data && data\.code\) \|\| ''/.test(source) && /dsFailureOf\(error\)/.test(source) && /'code\.passphraseRequired'/.test(source) && /'code\.passphraseRejected'/.test(source))
check('p5 datasource bundles: the export route is a real HTTP handler', /route === "\/datasources\/export"/.test(hostSource) && /route === "\/datasources\/bundle\/preview"/.test(hostSource) && /route === "\/datasources\/bundle\/import"/.test(hostSource))
// A refresh reads the tables the bundle mentions, not "the first 500", and three
// outcomes are reported apart: read, absent, and not read (timed out or failed).
// "Not read" must never read as "absent" or a join looks wrong when it is unknown.
check('share: the refresh echoes what it read, missed and never got to', /setShareRefresh\(\{/.test(source) && /share\.refreshChecked/.test(source) && /share\.refreshNotChecked/.test(source) && /share\.refreshMissing/.test(source))
check('share: an unread table is called unread, never missing', /t\('share\.refreshNotChecked'\)/.test(source) && /notChecked/.test(source) && /t\('share\.reason\.not_checked'\)/.test(source))
// The server sends a per-table reason for every unread table. A list of bare
// names made "the budget ran out" and "the connection broke" look the same, so
// the panel has to carry the reasons through and print one next to each name.
check(
  'share: an unread table says why it was not read',
  /reasons: data\.notCheckedReasons \|\| \{\}/.test(source) &&
    /const refreshReason = \(name\) => \{/.test(source) &&
    /shareRefresh\.notChecked\.map\(\(name\) =>/.test(source) &&
    /`\$\{name\}\$\{refreshReason\(name\)\}`/.test(source) &&
    /t\('share\.reason\.budget'\)/.test(source) &&
    /t\('share\.reason\.connection'\)/.test(source) &&
    /t\('share\.reason\.statement'\)/.test(source),
)
check(
  'share: the timeout says how many were read and stops implying a full run',
  /timedOut: Boolean\(data\.timedOut\)/.test(source) && /t\('share\.refreshTimedOut'\)/.test(source),
)
check('share: the schema being read can be named and is shown', /shareSchema/.test(source) && /apiPost\('\/bundle\/refresh-catalog', \{\s*datasource: shareTarget,\s*schema: schemaValue\(\)/.test(source) && /t\('share\.schemaUsed'\)/.test(source))
check('share: two schemas that disagree are ambiguous, not a guess', /ambiguous_schema:/.test(source) && /t\('share\.reason\.ambiguous_schema'\)/.test(source))
check(
  'share: a column held by another schema names it instead of switching',
  /column_in_other_schema: t\('share\.reason\.column_in_other_schema'\)/.test(source) &&
    /item\.detail \? ` \(\$\{item\.detail\}\)`/.test(source),
)
check('share: the preview names the schema it was checked against', /plan\.catalogSchema/.test(source) && /t\('share\.schemaUsed'\)/.test(source))
// A hung refresh must not look like a finished one, and every notChecked reason
// the server can emit must have a label — the watchdog adds budget, connection
// and statement on top of the catalog reasons.
check(
  'share: a timed-out refresh says how far it got',
  /timedOut: Boolean\(data\.timedOut\)/.test(source) &&
    /data\.timedOut\s*\n?\s*\? fmt\(t\('share\.refreshTimedOut'\)/.test(source),
)
check(
  'share: budget, connection and statement reasons have labels',
  /budget: t\('share\.reason\.budget'\)/.test(source) &&
    /connection: t\('share\.reason\.connection'\)/.test(source) &&
    /statement: t\('share\.reason\.statement'\)/.test(source),
)
// Export used to write the host's whole answer to disk, so the file had no
// `schemaVersion` and the import step refused it as "unknown bundle
// schemaVersion None" — exporting then importing could not work. The file must
// be the bundle, and the count beside the button must be counted from it.
check(
  'share: export writes the bundle to disk, not the envelope around it',
  /const bundleValue = data\.bundle && typeof data\.bundle === 'object' \? data\.bundle : data/.test(source) &&
    /new Blob\(\[JSON\.stringify\(bundleValue, null, 2\)\]/.test(source) &&
    /edges: \(bundleValue\.edges \|\| \[\]\)\.length/.test(source) &&
    /scenes: \(bundleValue\.scenes \|\| \[\]\)\.length/.test(source),
)
check(
  'share: a file downloaded before the export shape was fixed still imports',
  /const inner = parsed\.bundle/.test(source) &&
    /parsed\.schemaVersion === undefined\) return inner/.test(source),
)
// The preview card already prints "will add N joins, M scenes". A notice on top
// of it printed the same sentence again, so the tab said it twice.
check(
  'share: the preview counts are printed once, in the preview card',
  /setShareNotice\(null\)[\s\S]{0,400}apiPost\('\/bundle\/preview'/.test(source) &&
    !/setShareNotice\(fmt\(t\('share\.previewDone'\)/.test(source),
)
// A scene is named and a datasource keeps one per name, so an arrival whose
// name is taken is skipped rather than written as a second copy. The preview
// has to say which names were left alone, or "0 scenes" reads as a broken import.
check(
  'share: scenes skipped by name are listed, not silently dropped',
  /const sceneConflicts = plan\.sceneConflicts \|\| \[\]/.test(source) &&
    /t\('share\.sceneConflicts'\)/.test(source) &&
    /sceneConflicts\.map\(/.test(source),
)
// "There is no cached directory" and "that directory is over a week old" cannot
// both be true, and the panel printed both at once.
check(
  'share: no catalog and an old catalog are never said together',
  /catalogStale && !plan\.catalogHint/.test(source),
)
/* There is no default source any more, so nothing may quietly pick one. The
   three pages that used to fall back to `isDefault` now fall back to the first
   entry, which is a decision the person made by looking at the list — and the
   share page's picker must not offer an empty "default" choice, because the
   server refuses a call that names none. */
for (const [name, start, end] of [
  ['graph', 'const graphTarget =', 'const loadGraph ='],
  ['trace', 'const traceTarget =', 'const [textPolicyDraft'],
  ['scenes', 'const sceneTarget =', 'const loadSceneRows ='],
]) {
  const block = source.slice(source.indexOf(start), source.indexOf(end))
  check(`${name} page: no isDefault fallback`, block.length > 0 && !/isDefault/.test(block), block.slice(0, 160))
  check(`${name} page: it falls back to the first listed source`, /return sources\[0\] \? sources\[0\]\.id : ''/.test(block), block.slice(0, 160))
}
const sharePicker = source.slice(source.indexOf("'aria-label': t('share.source')"), source.indexOf('sources.map((source) => h(\'option\''))
check('share page: the source picker offers no empty "default" choice', sharePicker.length > 0 && !/sources\.default/.test(sharePicker), sharePicker)
const renamePost = source.slice(source.indexOf("name,\n            kind: source.kind,"), source.indexOf('config: source.config', source.indexOf("name,\n            kind: source.kind,")))
check('sources: renaming no longer sends an isDefault field', renamePost.length > 0 && !/isDefault/.test(renamePost), renamePost)
// An audit line written before this change named no source, so it must keep
// reading as "default" — the pill is a record of the past, not a live choice.
check(
  'audit: an old line that named no source still reads as default',
  /entry\.datasource \|\| t\('sources\.default'\)/.test(source),
)

check('runtime: a catalog write failure is shown, not swallowed', /t\('diag\.catalogFailures'\)/.test(source) && /catalogHealth/.test(source) && /t\('diag\.catalogLastFailure'\)/.test(source))
/* "Read the docs" is a better answer when it lands on a folder: the row names
   the docs directory the package ships and the button opens it. */
check(
  'runtime: the docs folder is named and can be opened',
  /t\('diag\.docsDir'\)/.test(source) &&
    /data\.runtime\.docsDir/.test(source) &&
    /revealFolder\('docs'\)/.test(source) &&
    /apiPost\('\/reveal', \{ which \}\)/.test(source),
)
check(
  'runtime: a docs folder that is missing says so instead of pretending',
  /data\.runtime\.docsPresent === false/.test(source) && /t\('diag\.docsMissing'\)/.test(source),
)

// Every outside client can be wired up either way: one button writes a stdio
// command entry, the other writes the shared HTTP endpoint. The chosen form is
// sent explicitly so the Host does not have to guess from the client's shape.
const clientsCard = source.slice(source.indexOf('const renderClientRow ='), source.indexOf('const renderTools = ()'))
check('clients: each row offers both a stdio and an HTTP button', /onClick: \(\) => configureClient\(client, 'stdio'\)/.test(clientsCard) && /onClick: \(\) => configureClient\(client, 'http'\)/.test(clientsCard))
check(
  'clients: the chosen transport is sent to the Host',
  /apiPost\('\/clients\/configure', \{\s*client: client\.id,\s*transport,/.test(source),
)
/* Standalone writes the launcher-based stdio entry, the same one
   `dsh-db-mcp client-config` writes: the client has to keep starting the
   installed package after an upgrade, and an npx cache path would not. The
   extra field is only ever sent by the standalone page; DSH's request is
   unchanged, which is why the flag rides on `standalone` and not on the
   transport. */
check(
  'clients: the standalone page asks for the launcher entry',
  /\.\.\.\(standalone \? \{ launcher: true \} : \{\}\),/.test(source),
)
check('clients: the busy state is per client and transport', /clientBusy === `\$\{client\.id\}:stdio`/.test(clientsCard) && /clientBusy === `\$\{client\.id\}:http`/.test(clientsCard))
check('clients: a configured row shows which transport it uses', /transportLabel\(client\.transport\)/.test(clientsCard) && /const transportLabel = \(transport\) =>\s*\n\s*transport === 'stdio' \? 'stdio' : String\(transport \|\| ''\)\.toUpperCase\(\)/.test(source))

// The tools card used to answer with a checkbox while every other on/off in the
// panel was a track switch. Same control now, so "on" looks the same everywhere;
// the checkbox class is gone rather than left behind unused.
const toolRule = source.slice(source.indexOf('      .dbmcp-tool {'), source.indexOf('      .dbmcp-card-head {'))
check('tools card: the checkbox styling is gone', !/\.dbmcp-tool-pick\s*\{/.test(source))
check(
  'tools card: the row switch reuses the panel switch',
  /\.dbmcp-tool \.dbmcp-switch \{/.test(toolRule),
  (toolRule.match(/\.dbmcp-tool \.dbmcp-switch \{[^}]*\}/) || [''])[0].replace(/\s+/g, ' '),
)
check('tools card: rows are the height of one line of text', /padding: 4px 9px/.test(toolRule), toolRule.slice(0, 60))
const toolsCard = source.slice(source.indexOf('const renderTools = ()'), source.indexOf('let body'))
check('tools card: each row flips through the switch component', /h\(Switch, \{/.test(toolsCard), toolsCard.slice(0, 60))
check('tools card: no checkbox input is left in the row', !/className: 'dbmcp-tool-pick'/.test(source))
// The list is the one setting on this page that an outside client never feels:
// the filter runs in the Host, so HTTP clients still see every tool. The card
// has to say that itself rather than rely on the safety page.
check(
  'tools card: it says the list is DSH-only',
  /className: 'dbmcp-hint is-scope' \}, t\('tools\.dshOnly'\)/.test(toolsCard),
)
check(
  'tools card: the DSH-only note names the other path',
  /tools\.dshOnly'/.test(source) &&
    /HTTP endpoint still sees every tool/.test(source) &&
    /接入 HTTP 端点的客户端仍然能看到全部工具/.test(source),
)
/* Six headings and twenty-one rows is a page you scroll rather than read. A
   folded group keeps its switch, its name and its count — those are what a
   reader checks without opening it — and drops only the rows. Folding is a
   browser preference, never a Host setting, so it lives in the panel store. */
check(
  'tools card: a folded group drops its rows and keeps its heading',
  /const folded = toolsFolded\.includes\(group\.id\)/.test(toolsCard) &&
    /folded\s*\n?\s*\? null\s*\n?\s*: h\(/.test(toolsCard),
  (toolsCard.match(/const folded = [^\n]*/) || [''])[0],
)
check(
  'tools card: the heading itself is the fold control',
  /className: 'dbmcp-tool-group-head',\s*\n\s*onClick: \(\) => toggleToolGroupFolded\(group\.id\)/.test(toolsCard) &&
    /className: 'dbmcp-fold' \+ \(folded \? '' : ' is-open'\)/.test(toolsCard) &&
    /'aria-expanded': !folded/.test(toolsCard),
)
check(
  'tools card: folding does not reach the Host',
  /const toggleToolGroupFolded = \(id\) => \{[\s\S]{0,320}writePanel\(\{ toolsFolded: next \}\)/.test(source) &&
    !/toolsFolded[\s\S]{0,120}apiPost/.test(source),
)
check(
  'tools card: the folded groups come back after a reload',
  /const \[toolsFolded, setToolsFolded\] = React\.useState\(\(\) =>\s*\n\s*Array\.isArray\(savedPanel\.toolsFolded\)/.test(source),
)
check(
  'tools card: a folded group dims its name',
  /\.dbmcp-tool-group\.is-folded \.dbmcp-tool-group-name \{[^}]*label-secondary/.test(
    source.slice(source.indexOf('      .dbmcp-tool-group {'), source.indexOf('      .dbmcp-tool {')),
  ),
)
/* One arrow per section still meant six clicks to put the card away, so the
   title row carries the same move over the whole list. Two buttons rather than
   one toggle: "fold all" while everything is open and "unfold all" while a
   single section is open are different promises, and a toggle would have to
   pick one of them to be wrong about. */
check(
  'tools card: the whole card can be folded and unfolded at once',
  /const setEveryToolGroupFolded = \(folded\) => \{\s*\n\s*const next = folded \? toolGroupIds : \[\]/.test(source) &&
    /t\('tools\.foldAll'\)/.test(source) &&
    /t\('tools\.unfoldAll'\)/.test(source) &&
    /tools\.foldAllHint/.test(source) &&
    /tools\.unfoldAllHint/.test(source),
)
check(
  'tools card: each bulk button is off while its state already holds',
  /disabled: toolGroupIds\.every\(\(id\) => toolsFolded\.includes\(id\)\)/.test(source) &&
    /disabled: toolGroupIds\.every\(\(id\) => !toolsFolded\.includes\(id\)\)/.test(source),
)
check(
  'tools card: the bulk buttons live in the title row',
  /const renderTools = \(\) =>[\s\S]{0,900}actions:\s*\n\s*toolGroupIds\.length > 1/.test(source),
)

check(
  'import filter matches name/host/user',
  connectionMatches({ name: 'mysql', target: '127.0.0.1:3306 / demo', user: 'demo' }, 'demo') === true &&
    connectionMatches({ name: 'mysql' }, 'postgres') === false,
)

/* An unmappable row carries nothing but its reason, and that reason is exactly
   what a bug report needs — "incomplete host/database in the DBeaver entry
   (host=…, database=…, url=…)" is too long to retype. So the row offers a copy
   action next to the text, and only such a row does: an importable one shows a
   target instead, and a duplicate is already in the registry. */
const importBody = source.slice(source.indexOf('function ImportView'), source.indexOf('function SchemaView'))
check(
  'import: an unmappable row offers its reason to copy',
  /const unmappable = !item\.importable && !duplicate && Boolean\(item\.reason\)/.test(importBody) &&
    /unmappable[\s\S]{0,900}copyReason\(item\.id, item\.reason\)/.test(importBody),
)
check(
  'import: the copy button reports its own success',
  /copiedReason === item\.id \? t\('import\.copied'\) : t\('import\.copyReason'\)/.test(importBody),
)
check(
  'import: a copy that fails says so instead of staying silent',
  /const copyReason = async[\s\S]{0,500}setState\(\(prev\) => \(\{ \.\.\.prev, error: /.test(importBody),
)
check(
  'import: the reason text itself is still printed',
  /unmappable\s*\n\s*\? h\('span', \{ className: 'dbmcp-item-reason-text' \}, item\.reason\)/.test(importBody),
)

/* DBeaver's Navigator is a folder tree, so the import page is one too. The tree
   is built from the paths the Host sends, and a folder's pick box only ever
   counts the eligible rows the current filter still shows inside it. */
{
  const { dbeaverImportTree, importPickState, nextImportSelection, ImportFolderNode } = mod.__test
  const importSource = {
    folders: [
      { path: 'team', name: 'team', parent: null },
      { path: 'archive', name: 'archive', parent: null },
      { path: 'team/prod', name: 'prod', parent: 'team' },
      { path: 'team/prod/read only', name: 'read only', parent: 'team/prod' },
    ],
    connections: [
      { id: 'root', name: 'Root DB', kind: 'postgres', target: 'root-db', user: 'r', importable: true },
      { id: 'prod-a', name: 'Prod A', folder: 'team/prod', importable: true, hasPassword: true },
      { id: 'prod-b', name: 'Prod B', folder: 'team/prod', importable: true, alreadyImported: true },
      { id: 'prod-bad', name: 'Broken', folder: 'team/prod', importable: false, reason: 'incomplete' },
      { id: 'prod-ro', name: 'Prod RO', folder: '/team/prod/read only/', importable: true },
    ],
  }
  const tree = dbeaverImportTree(importSource, '')
  const team = tree.folders.find((node) => node.path === 'team')
  const prod = team && team.folders[0]
  const readOnly = prod && prod.folders[0]
  check(
    'import tree: DBeaver folders keep their declared order and nesting',
    tree.folders.map((node) => node.path).join(',') === 'team,archive' &&
      team.folders.map((node) => node.path).join(',') === 'team/prod' &&
      prod.folders.map((node) => node.path).join(',') === 'team/prod/read only',
    JSON.stringify(tree.folders.map((node) => node.path)),
  )
  check(
    'import tree: a folder holds its direct connections and declares an empty one too',
    prod.items.map((item) => item.id).join(',') === 'prod-a,prod-b,prod-bad' &&
      readOnly.items.map((item) => item.id).join(',') === 'prod-ro' &&
      tree.folders.find((node) => node.path === 'archive').allItems.length === 0,
  )
  check(
    'import tree: a nested folder is part of its parent pick list',
    team.allItems.map((item) => item.id).join(',') === 'prod-a,prod-b,prod-bad,prod-ro' &&
      prod.allItems.length === 4,
  )
  check('import tree: DBeaver connections outside every folder stay loose', tree.loose.map((item) => item.id).join(',') === 'root')
  const implicit = dbeaverImportTree(
    { folders: [], connections: [{ id: 'deep', name: 'Deep', folder: '/auto/child/', importable: true }] },
    '',
  )
  const auto = implicit.folders[0]
  check(
    'import tree: a connection path missing its folder entries still nests',
    auto && auto.path === 'auto' && auto.folders[0].path === 'auto/child' && auto.allItems[0].id === 'deep',
  )
  const filtered = dbeaverImportTree(importSource, 'prod-a')
  check(
    'import tree: a filter keeps only branches with matching connections',
    filtered.folders.map((node) => node.path).join(',') === 'team' &&
      filtered.folders[0].folders.map((node) => node.path).join(',') === 'team/prod' &&
      filtered.folders[0].folders[0].folders.length === 0 &&
      filtered.folders[0].allItems.map((item) => item.id).join(',') === 'prod-a' &&
      filtered.loose.length === 0,
    JSON.stringify(filtered),
  )

  check(
    'import pick: three states count only the eligible shown rows',
    importPickState([], []) === 'empty' &&
      importPickState(['a', 'b'], []) === 'none' &&
      importPickState(['a', 'b'], ['a']) === 'some' &&
      importPickState(['a', 'b'], ['a', 'b']) === 'all' &&
      importPickState(['a', 'b'], ['a', 'elsewhere']) === 'some',
  )
  const originalPick = ['elsewhere']
  const partialPick = nextImportSelection(originalPick, ['a', 'b'])
  const fullPick = nextImportSelection(partialPick, ['b'])
  check(
    'import pick: picking a group adds its rows and leaves other ticks alone',
    partialPick.join(',') === 'elsewhere,a,b' && originalPick.join(',') === 'elsewhere',
  )
  check(
    'import pick: a partial group completes, a complete group clears only its own rows',
    fullPick.join(',') === 'elsewhere,a' && nextImportSelection(fullPick, ['a']).join(',') === 'elsewhere',
  )
  check('import pick: an empty group is a no-op', nextImportSelection(partialPick, []) === partialPick)

  const pickableIds = ['prod-a', 'prod-ro']
  const renderFolder = (selected, collapsed = [], actions = {}) =>
    render('import folder: node renders', () =>
      ImportFolderNode({
        t,
        node: team,
        selected,
        existing: [],
        pickableIds,
        collapsed,
        onTogglePick: (ids) => {
          actions.picked = ids
        },
        onToggleCollapse: (path) => {
          actions.folded = path
        },
        copiedReason: null,
        toggle: () => {},
        copyReason: () => {},
      }),
    )
  const folderActions = {}
  const mixedTree = renderFolder(['prod-a'], [], folderActions)
  const picks = collect(mixedTree, (node) => node.type === 'input' && node.props.className === 'dbmcp-group-pick')
  check(
    'import folder: parent and child pick boxes show a partial selection',
    picks.length === 3 && picks[0].props['aria-checked'] === 'mixed' && picks[1].props['aria-checked'] === 'mixed',
  )
  check(
    'import folder: the parent pick box carries every eligible descendant row',
    picks[0].props.checked === false &&
      (picks[0].props.onChange(), JSON.stringify(folderActions.picked) === JSON.stringify(['prod-a', 'prod-ro'])),
    JSON.stringify(folderActions.picked),
  )
  const rowPicks = collect(mixedTree, (node) => node.type === 'input' && node.props.type === 'checkbox' && !node.props.className)
  check(
    'import folder: connections stay ordinary checkbox rows, with taken rows disabled',
    rowPicks.length === 3 &&
      rowPicks.find((node) => node.props['aria-label'] === 'Prod A').props.checked === true &&
      rowPicks.find((node) => node.props['aria-label'] === 'Prod B').props.disabled === true &&
      texts(mixedTree).includes('incomplete'),
  )
  check(
    'import folder: the nested pick list ignores a partially ticked sibling folder',
    (picks[2].props.onChange(), JSON.stringify(folderActions.picked) === JSON.stringify(['prod-ro'])),
    JSON.stringify(folderActions.picked),
  )
  const allTree = renderFolder(['prod-a', 'prod-ro'])
  const allPicks = collect(allTree, (node) => node.type === 'input' && node.props.className === 'dbmcp-group-pick')
  check(
    'import folder: every ticked turns the parent pick box into a checked one',
    allPicks.every((node) => node.props.checked === true && node.props['aria-checked'] === 'true'),
  )
  const noneTree = renderFolder([])
  const nonePicks = collect(noneTree, (node) => node.type === 'input' && node.props.className === 'dbmcp-group-pick')
  const archive = tree.folders.find((node) => node.path === 'archive')
  const emptyTree = render('import folder: empty folder renders', () =>
    ImportFolderNode({
      t,
      node: archive,
      selected: [],
      existing: [],
      pickableIds,
      collapsed: [],
      onTogglePick: () => {},
      onToggleCollapse: () => {},
      copiedReason: null,
      toggle: () => {},
      copyReason: () => {},
    }),
  )
  const emptyPicks = collect(emptyTree, (node) => node.type === 'input' && node.props.className === 'dbmcp-group-pick')
  check(
    'import folder: an empty folder has a disabled pick box, not a checked one',
    nonePicks.length === 3 &&
      nonePicks.every((node) => node.props['aria-checked'] === 'false' && node.props.checked === false) &&
      emptyPicks.length === 1 &&
      emptyPicks[0].props.disabled === true &&
      emptyPicks[0].props['aria-checked'] === 'false',
  )
  const foldActions = {}
  const foldedTree = renderFolder([], ['team/prod'], foldActions)
  const foldButtons = collect(foldedTree, (node) => node.type === 'button' && node.props.className.includes('dbmcp-fold'))
  check(
    'import folder: folding a folder hides its rows and nested folders only',
    foldButtons.length === 2 &&
      foldButtons.find((node) => node.props['aria-label'] === 'prod').props['aria-expanded'] === false &&
      !texts(foldedTree).includes('Prod A') &&
      texts(foldedTree).includes('prod'),
  )
  check(
    'import folder: the fold control names the folder path it toggles',
    (foldButtons.find((node) => node.props['aria-label'] === 'prod').props.onClick(), foldActions.folded === 'team/prod'),
  )
  check(
    'import folder: nested levels are drawn with a quiet guide line',
    /\.dbmcp-scan-folder-body\s*\{[\s\S]*?border-left: 1px solid var\(--dsw-alias-border-l1\)/.test(styleSource),
  )
}

/* Renaming from the import page changes the connection where DBeaver stores it.
   The rows are still rendered directly so the editing controls can be exercised
   without a browser. */
{
  const { ImportRow } = mod.__test
  const file = 'C:/DBeaver/workspace6/General/.dbeaver/data-sources.json'
  const item = { id: 'prod', name: 'Old name', kind: 'postgres', target: 'db:5432/app', user: 'app', hasPassword: true, importable: true }
  const calls = []
  const rename = (overrides = {}) => ({
    draft: null,
    busy: false,
    error: null,
    locked: false,
    begin: (targetFile, target) => calls.push(['begin', targetFile, target.id]),
    change: (name) => calls.push(['change', name]),
    cancel: () => calls.push(['cancel']),
    submit: () => calls.push(['submit']),
    ...overrides,
  })
  const makeRow = (renameOverrides) =>
    ImportRow({ t, item: { ...item }, selected: [], existing: [], copiedReason: null, toggle: () => {}, copyReason: () => {}, file, rename: rename(renameOverrides) })
  const display = render('import rename: a row offers an explicit rename action', makeRow)
  const button = display && collect(display, (node) => node.type === 'button' && node.props.className.includes('dbmcp-import-rename-btn'))[0]
  check(
    'import rename: the action names its DBeaver side effect and starts this row',
    button &&
      button.children[0] === 'import.rename' &&
      button.props.title === 'import.renameHint' &&
      button.props.disabled === false &&
      (button.props.onClick({ stopPropagation: () => calls.push(['stop']) }), calls.some((call) => call[0] === 'stop') && calls.some((call) => call[0] === 'begin' && call[1] === file && call[2] === 'prod')),
    JSON.stringify(calls),
  )
  const nameSpan = display && collect(display, (node) => node.type === 'span' && node.props.className === 'is-renamable')[0]
  check(
    'import rename: double-clicking the name starts the same edit',
    nameSpan && nameSpan.props.title === 'import.renameHint' && (nameSpan.props.onDoubleClick(), calls.filter((call) => call[0] === 'begin').length === 2),
  )
  const editing = render('import rename: the row becomes a form while editing', () =>
    makeRow({ draft: { file, id: 'prod', name: 'New name' } }),
  )
  const form = editing && collect(editing, (node) => node.type === 'form' && node.props.className.includes('dbmcp-import-rename'))[0]
  const input = editing && collect(editing, (node) => node.type === 'input' && node.props.type === 'text')[0]
  const save = editing && collect(editing, (node) => node.type === 'button' && node.props.type === 'submit')[0]
  const cancel = editing && collect(editing, (node) => node.type === 'button' && node.children.includes('group.cancel'))[0]
  check(
    'import rename: the form edits the draft and submits or cancels it',
    Boolean(form && input && save && cancel) &&
      input.props.value === 'New name' &&
      input.props.autoFocus === true &&
      input.props.placeholder === 'import.renamePlaceholder' &&
      (input.props.onChange({ target: { value: 'Next name' } }), calls.some((call) => call[0] === 'change' && call[1] === 'Next name')) &&
      (form.props.onSubmit({ preventDefault() {} }), calls.some((call) => call[0] === 'submit')) &&
      save.children[0] === 'group.save' &&
      (cancel.props.onClick(), calls.some((call) => call[0] === 'cancel')) &&
      (input.props.onKeyDown({ key: 'Escape', preventDefault() {} }), calls.filter((call) => call[0] === 'cancel').length === 2),
  )
  check(
    'import rename: editing replaces the button and explains the DBeaver write',
    editing &&
      collect(editing, (node) => node.type === 'button' && node.props.className.includes('dbmcp-import-rename-btn')).length === 0 &&
      texts(editing).includes('import.renameNote'),
  )
  const failed = render('import rename: a failed save stays in the form with its error', () =>
    makeRow({ draft: { file, id: 'prod', name: 'New name' }, error: 'could not update DBeaver' }),
  )
  check(
    'import rename: the failure is an alert inside the form',
    failed && texts(failed).includes('could not update DBeaver') && collect(failed, (node) => node.props.role === 'alert').length === 1,
  )
  const locked = render('import rename: another import locks the rename button', () => makeRow({ locked: true }))
  check(
    'import rename: import and rename cannot run together',
    locked && collect(locked, (node) => node.type === 'button' && node.props.className.includes('dbmcp-import-rename-btn'))[0].props.disabled === true &&
      /disabled: busy \|\| renameBusy \|\| Boolean\(renameDraft\) \|\| selected\.length === 0/.test(importBody) &&
      /if \(busy \|\| renameBusy \|\| renameDraft\) return/.test(importBody) &&
      /locked: busy \|\| renameBusy,/.test(importBody) &&
      /apiPost\('\/dbeaver\/rename', \{ id: target\.id, file: target\.file, name \}\)/.test(importBody),
  )
  check(
    'import rename: folder and loose rows both receive the file and rename controls',
    /file: source\.file,\s*rename,/.test(importBody) &&
      /file: props\.file,\s*rename: props\.rename/.test(importBody),
  )
}

const { Breadcrumbs } = mod.__test
const { localClock, localStamp } = mod.__test
const crumbs = render('breadcrumbs', () =>
  Breadcrumbs({ t, trail: [{ label: 'panel.title', onSelect: noop }, { label: 'form.new' }] }),
)
if (crumbs) {
  const nav = collect(crumbs, (node) => node.type === 'nav')
  const links = collect(crumbs, (node) => node.type === 'button' && node.props.className === 'dbmcp-crumb')
  const current = collect(crumbs, (node) => node.type === 'span' && node.props.className === 'dbmcp-crumb is-current')
  check('breadcrumbs: nav rendered', nav.length === 1)
  check('breadcrumbs: root step is a button', links.length === 1)
  check('breadcrumbs: current step is plain text', current.length === 1)
}

// src/tools.js renderer: a write has no result set, so its one-line summary must
// report the affected rows instead of a misleading "0 row(s)".
const { renderResult } = await import('../src/tools.js')
const writeText = renderResult({ ok: true, sql: 'update t set a = 1', columns: [], rows: [], rowCount: 0, affectedRows: 2, elapsedMs: 7 })
check('renderer: write reports affected rows', writeText === 'ok: 2 row(s) affected, 7ms', writeText)
const readText = renderResult({ ok: true, sql: 'select 1 as n', columns: ['n'], rows: [[1]], rowCount: 1, elapsedMs: 1 })
check('renderer: select keeps the table shape', readText.startsWith('n\n') && readText.endsWith('(1 row(s), 1ms)'), readText)
const ddlText = renderResult({ ok: true, sql: 'insert into t values (1)', columns: [], rows: [], rowCount: 0, elapsedMs: 2 })
check('renderer: a write without a rowcount still renders as a result set', ddlText.includes('(0 row(s), 2ms)'), ddlText)

// One statement across several sources is one answer with several halves. The
// value also carries `columns`/`rows` — but only nested inside each source — so
// without its own branch it renders as a single table of nothing in particular.
const fanOutText = renderResult({
  ok: true, sql: 'select id from ledger', changed: false, partial: false,
  sources: [
    { datasource: { id: 'shard-a' }, ok: true, columns: ['id'], rows: [[1], [2]], rowCount: 2, truncated: false, elapsedMs: 4 },
    { datasource: { id: 'shard-b' }, ok: true, columns: ['id'], rows: [[3]], rowCount: 1, truncated: false, elapsedMs: 6 },
  ],
  failed: [],
  merged: { columns: ['id'], rows: [[1], [2], [3]], rowCount: 3, truncated: false, partial: false, order: ['id'] },
  mergeSkipped: null, elapsedMs: 8,
})
check('renderResult: a fan-out shows every source and the merge',
  fanOutText.includes('shard-a') && fanOutText.includes('shard-b') && fanOutText.includes('merged rows: 3'),
  fanOutText.slice(0, 200))
check('renderer: a fan-out prints the statement it ran', fanOutText.includes('select id from ledger'), fanOutText.slice(0, 80))
check('renderer: a fan-out reads as text, not as JSON', !fanOutText.trimStart().startsWith('{') && fanOutText.includes('\n'), fanOutText.slice(0, 80))
check(
  'renderer: each source block counts its own rows',
  fanOutText.includes('shard-a — 2 row(s), 4ms') && fanOutText.includes('shard-b — 1 row(s), 6ms'),
  fanOutText,
)
check('renderer: the merged table carries its sort', fanOutText.includes('sorted by: id'), fanOutText)
check('renderer: a complete merge does not call itself partial', !fanOutText.includes('merged order is partial'), fanOutText)

const halfFailed = renderResult({
  ok: true, sql: 'select id from ledger', changed: false, partial: false,
  sources: [
    { datasource: { id: 'shard-a' }, ok: true, columns: ['id'], rows: [[1]], rowCount: 1, truncated: false, elapsedMs: 4 },
    { datasource: { id: 'shard-b' }, ok: false, error: { code: 'connection_error', message: 'connection refused' } },
  ],
  failed: ['shard-b'],
  merged: { columns: ['id'], rows: [[1]], rowCount: 1, truncated: false, partial: true, order: [] },
  mergeSkipped: null, elapsedMs: 9,
})
check('renderer: a refused source is named with its error', halfFailed.includes('shard-b — failed: connection_error: connection refused'), halfFailed)
/* `merged.partial` means the table is not the whole answer — a source failed,
   or one was cut at `max_rows`. It says nothing about ordering, and the old
   wording ("merged order is partial") claimed it did. The panel shows the same
   flag as a plain `partial` pill, so the text uses the panel's word. */
check(
  'renderer: a partial merge says what partial means',
  halfFailed.includes('partial: not every source answered, or a source was cut short'),
  halfFailed,
)
check('renderer: a partial merge no longer claims the order is partial', !halfFailed.includes('merged order is partial'), halfFailed)

const cutShort = renderResult({
  ok: true, sql: 'select id from ledger', changed: false, partial: true,
  sources: [
    { datasource: { id: 'shard-a' }, ok: true, columns: ['id'], rows: [[1]], rowCount: 1, truncated: true, elapsedMs: 4 },
  ],
  failed: [], merged: { columns: ['id'], rows: [[1]], rowCount: 1, truncated: false, partial: true, order: ['id'] },
  mergeSkipped: null, elapsedMs: 5,
})
check(
  'renderer: a merge built from a cut-short source reads as partial too',
  cutShort.includes('partial: not every source answered, or a source was cut short'),
  cutShort,
)

const writeFanOut = renderResult({
  ok: true, sql: 'delete from ledger where id = 1', changed: true, partial: false,
  sources: [
    { datasource: { id: 'shard-a' }, ok: true, columns: [], rows: [], rowCount: 0, affectedRows: 2, truncated: false, elapsedMs: 4 },
    { datasource: { id: 'shard-b' }, ok: true, columns: [], rows: [], rowCount: 0, affectedRows: 1, truncated: false, elapsedMs: 5 },
  ],
  failed: [], merged: null, mergeSkipped: 'a statement that changes data returns no rows to merge', elapsedMs: 11,
})
check(
  'renderer: a fan-out write reports each source affected rows',
  writeFanOut.includes('shard-a — 2 row(s) affected, 4ms') && writeFanOut.includes('shard-b — 1 row(s) affected, 5ms'),
  writeFanOut,
)
check('renderer: a fan-out write says why there is no merged table', writeFanOut.includes('returns no rows to merge'), writeFanOut)
check('renderer: a skipped merge never prints a merged table', !writeFanOut.includes('merged rows:'), writeFanOut)

// A write that reached some shards and not others is the one fan-out outcome a
// reader must not have to infer from the per-source lines.
const halfApplied = renderResult({
  ok: true, sql: 'delete from ledger where id = 1', changed: true, partial: true,
  sources: [
    { datasource: { id: 'shard-a' }, ok: true, columns: [], rows: [], rowCount: 0, affectedRows: 2, truncated: false, elapsedMs: 4 },
    { datasource: { id: 'shard-b' }, ok: false, error: { code: 'read_only', message: 'datasource shard-b is read-only' } },
  ],
  failed: ['shard-b'], merged: null, mergeSkipped: 'a statement that changes data returns no rows to merge', elapsedMs: 7,
})
check('renderer: a half-applied write says it is half-applied', halfApplied.includes('half-applied'), halfApplied)

const noMerge = renderResult({
  ok: true, sql: 'select id from ledger', changed: false, partial: false,
  sources: [
    { datasource: { id: 'shard-a' }, ok: true, columns: ['id'], rows: [[1]], rowCount: 1, truncated: false, elapsedMs: 2 },
  ],
  failed: [], merged: null, mergeSkipped: null, elapsedMs: 3,
})
check('renderer: merge:false never prints a merged table', !noMerge.includes('merged rows:') && noMerge.includes('shard-a'), noMerge)

// describe_table also reports the join facts. They belong under the column list,
// not in a JSON blob the model has to parse.
const described = renderResult({
  ok: true,
  datasource: { id: 'chinook', kind: 'sqlite' },
  table: 'InvoiceLine',
  schema: 'main',
  comment: 'one row per sold item',
  rowEstimate: 2240,
  primaryKey: ['InvoiceLineId'],
  columns: [
    { name: 'InvoiceLineId', type: 'INTEGER', nullable: false, default: null, primaryKey: true },
    { name: 'TrackId', type: 'INTEGER', nullable: false, default: null, primaryKey: false, comment: 'which track' },
  ],
  foreignKeys: [{ column: 'TrackId', refTable: 'Track', refColumn: 'TrackId', name: null }],
  indexes: [{ name: 'IFK_InvoiceLineTrackId', columns: ['TrackId'], unique: false }],
})
check('renderer: describe names the table and its comment', described.includes('main.InvoiceLine') && described.includes('-- one row per sold item'), described)
check('renderer: describe shows the row estimate', described.includes('~2240 row(s) (estimate)'), described)
check('renderer: describe leaves joins to the relation graph', !described.includes('foreign keys:'), described)
check('renderer: describe lists indexes with their columns', described.includes('IFK_InvoiceLineTrackId (TrackId)'), described)
check('renderer: describe keeps the column comments', described.includes('-- which track'), described)
check('renderer: a describe with no keys does not print empty sections', !renderResult({ ok: true, table: 't', columns: [{ name: 'a', type: 'TEXT', nullable: true, primaryKey: false }], primaryKey: [], indexes: [], comment: null, rowEstimate: null }).includes('indexes:'))

const related = renderResult({
  ok: true,
  datasource: { id: 'shop', kind: 'sqlite' },
  edges: [
    {
      id: 'e_9c1f2a',
      from: { table: 'orders', column: 'customer_id' },
      to: { table: 'customers', column: 'id' },
      source: 'fk',
      status: 'confirmed',
      condition: null,
      stats: { confirmCount: 3, avgFanout: 1 },
    },
  ],
  counts: { pending: 2, confirmed: 1, trusted: 0, stale: 0, rejected: 1 },
  total: 1,
  truncated: false,
})
check('renderer: edges read as join paths', related.includes('orders.customer_id -> customers.id'), related)
check('renderer: an edge carries its source and status', related.includes('fk · confirmed'), related)
/* The id has to be on the line: feedback_relation, delete_edge and
   set_relation_condition all take one, and the renderer was the only place a
   caller could not read it. */
check('renderer: an edge names the id the write tools take', related.includes('e_9c1f2a'), related)
/* The note is the evidence the join was recorded from, and a graph read back
   without it hides why the edge is there. */
const annotated = renderResult({
  ok: true,
  edges: [
    {
      id: 'e_1a2b3c',
      from: { table: 'orders', column: 'customer_id' },
      to: { table: 'customers', column: 'id' },
      source: 'manual',
      status: 'confirmed',
      condition: null,
      note: 'src/main/java/demo/Order.java:31',
      places: ['mapper/OrderMapper.xml:18'],
      stats: { confirmCount: 2 },
    },
  ],
  counts: { pending: 0, confirmed: 1, trusted: 0, stale: 0, rejected: 0 },
  total: 1,
  truncated: false,
})
check('renderer: an edge carries the note that says where it came from', annotated.includes('src/main/java/demo/Order.java:31'), annotated)
check('renderer: an edge lists the places it was seen at', annotated.includes('seen at mapper/OrderMapper.xml:18'), annotated)
check(
  'renderer: an edge with no id still renders',
  renderResult({
    ok: true,
    edges: [
      {
        from: { table: 'a', column: 'b_id' },
        to: { table: 'b', column: 'id' },
        source: 'fk',
        status: 'pending',
        condition: null,
        stats: {},
      },
    ],
    counts: { pending: 1, confirmed: 0, trusted: 0, stale: 0, rejected: 0 },
    total: 1,
    truncated: false,
  }).includes('a.b_id -> b.id'),
)
check('renderer: the edge header counts every status', related.includes('2 pending') && related.includes('1 rejected'), related)
check(
  'renderer: a filtered graph with no rows still counts what exists',
  renderResult({ ok: true, edges: [], counts: { pending: 2, confirmed: 0, trusted: 0, stale: 0, rejected: 0 }, total: 0, truncated: false }).startsWith('no edges match — 2 pending'),
)
check(
  'renderer: an empty graph points at discover_relations',
  renderResult({ ok: true, edges: [], counts: { pending: 0, confirmed: 0, trusted: 0, stale: 0, rejected: 0 }, total: 0, truncated: false }).includes('discover_relations'),
)
check(
  'renderer: an edge condition is shown with the path',
  renderResult({
    ok: true,
    edges: [
      {
        from: { table: 't_trans', column: 'order_id' },
        to: { table: 't_order', column: 'id' },
        source: 'manual',
        status: 'trusted',
        condition: "status = 'POSTED'",
        stats: {},
      },
    ],
    counts: { pending: 0, confirmed: 0, trusted: 1, stale: 0, rejected: 0 },
    total: 1,
    truncated: false,
  }).includes("when status = 'POSTED'"),
)

const feedback = renderResult({
  ok: true,
  previousStatus: 'pending',
  edge: {
    from: { table: 't_trans', column: 'order_id' },
    to: { table: 't_order', column: 'id' },
    source: 'fk',
    status: 'confirmed',
    stats: { confirmCount: 1, rejectCount: 0, avgFanout: 1, lastFailure: null },
  },
})
check('renderer: feedback reads as a status move', feedback.includes('fk · pending -> confirmed'), feedback)
check('renderer: feedback reports the counters it changed', feedback.includes('1 confirmed') && feedback.includes('fanout 1'), feedback)
check(
  'renderer: a rejection carries its reason',
  renderResult({
    ok: true,
    previousStatus: 'pending',
    edge: {
      from: { table: 'a', column: 'id' },
      to: { table: 'b', column: 'id' },
      source: 'manual',
      status: 'stale',
      stats: { confirmCount: 0, rejectCount: 1, lastFailure: { verdict: 'too_many', reason: 'not_unique' } },
    },
  }).includes('last failure: too_many (not_unique)'),
)
check(
  'renderer: proposing a new edge says it starts out pending',
  renderResult({
    ok: true,
    created: true,
    edge: {
      from: { table: 'a', column: 'id' },
      to: { table: 'b', column: 'id' },
      source: 'manual',
      status: 'pending',
      stats: {},
    },
  }).includes('new edge — it starts out pending'),
)
/* The line right after a proposal is the one that gets confirmed, and the id is
   the only handle feedback_relation takes. */
check(
  'renderer: a proposed edge hands back the id to confirm it with',
  renderResult({
    ok: true,
    created: true,
    edge: {
      id: 'e_5f2c81',
      from: { table: 'a', column: 'b_id' },
      to: { table: 'b', column: 'id' },
      source: 'manual',
      status: 'pending',
      stats: {},
    },
  }).includes('e_5f2c81'),
)
/* The cost is why a caller decides whether to confirm now or add a condition. */
check(
  'renderer: a proposal on an unindexed column warns about the scan',
  renderResult({
    ok: true,
    created: true,
    cost: { indexed: false, rowEstimate: 4200000 },
    edge: {
      id: 'e_77aa01',
      from: { table: 't_trans', column: 'order_id' },
      to: { table: 't_order', column: 'order_no' },
      source: 'manual',
      status: 'pending',
      stats: {},
    },
  }).includes('no index') &&
    renderResult({
      ok: true,
      created: true,
      cost: { indexed: false, rowEstimate: 4200000 },
      edge: {
        id: 'e_77aa01',
        from: { table: 't_trans', column: 'order_id' },
        to: { table: 't_order', column: 'order_no' },
        source: 'manual',
        status: 'pending',
        stats: {},
      },
    }).includes('~4200000 row(s)'),
)
check(
  'renderer: clearing a condition says so',
  renderResult({
    ok: true,
    changed: true,
    edge: {
      from: { table: 'a', column: 'id' },
      to: { table: 'b', column: 'id' },
      source: 'manual',
      status: 'confirmed',
      condition: null,
      stats: {},
    },
  }).includes('condition cleared'),
)
check(
  'renderer: deleting an edge names it and counts what is left',
  renderResult({
    ok: true,
    deleted: { from: { table: 'a', column: 'id' }, to: { table: 'b', column: 'id' } },
    counts: { pending: 2, confirmed: 0, trusted: 0, stale: 0, rejected: 0 },
  }).includes('removed a.id -> b.id  (2 pending left)'),
)

const minedClean = renderResult({
  ok: true,
  mined: 2,
  ambiguous: [],
  imported: 1,
  updated: 0,
  skipped: 1,
  edges: [],
  counts: { pending: 1, confirmed: 0, trusted: 0, stale: 0, rejected: 0 },
})
check('renderer: a mined join says where it came from', minedClean.includes('mined 2 join(s) from the audit log'), minedClean)
check('renderer: mining reports what was new and what was already known', minedClean.includes('1 new, 1 already known'), minedClean)
check('renderer: mining shows the graph it left behind', minedClean.includes('graph now: 1 pending'), minedClean)

const minedAmbiguous = renderResult({
  ok: true,
  mined: 2,
  imported: 0,
  updated: 0,
  skipped: 0,
  edges: [],
  counts: { pending: 0, confirmed: 0, trusted: 0, stale: 0, rejected: 0 },
  ambiguous: [
    { left: { table: 't_note', column: 'trans_id' }, right: { table: 't_trans', column: 'id' }, hits: 1, reason: 'neither unique' },
  ],
})
check(
  'renderer: an undecidable direction names both columns and why',
  minedAmbiguous.includes('t_note.trans_id = t_trans.id  (neither unique)'),
  minedAmbiguous,
)
check('renderer: an ambiguous pair points at the way to decide it', minedAmbiguous.includes('propose_relation'), minedAmbiguous)

const minedEmpty = renderResult({ ok: true, mined: 0, ambiguous: [], imported: 0, updated: 0, skipped: 0, edges: [], counts: {} })
check('renderer: an empty log says so instead of pretending', minedEmpty.includes('holds no statement that joined two tables'), minedEmpty)

const walked = renderResult({
  ok: true,
  value: 'A001',
  direction: 'down',
  elapsedMs: 12,
  entry: { table: 't_order', column: 'id', picked: true, candidates: [] },
  summary: { tablesHit: 2, tablesVisited: 3, rowsRead: 4, steps: 2, depthReached: 1 },
  steps: [
    {
      index: 1,
      depth: 0,
      table: 't_order',
      condition: { column: 'id', operator: 'in', binds: ['1'], extra: null },
      sql: 'select * from t_order where "id" in (?) limit 2',
      rows: 1,
      truncated: false,
      status: 'hit',
      edge: null,
      sample: { columns: ['id'], rows: [[1]] },
      note: null,
    },
    {
      index: 2,
      depth: 1,
      table: 't_trans',
      condition: { column: 'order_id', operator: 'in', binds: ['1'], extra: null },
      sql: 'select * from t_trans where "order_id" in (?) limit 2',
      rows: 0,
      truncated: false,
      status: 'empty',
      edge: { source: 'fk', status: 'confirmed', from: { table: 't_trans', column: 'order_id' }, to: { table: 't_order', column: 'id' } },
      sample: { columns: [], rows: [] },
      note: null,
    },
  ],
  pending: [
    {
      edge: { from: { table: 't_line', column: 'trans_id' }, to: { table: 't_trans', column: 'id' }, status: 'pending' },
      /* The server hands `wouldReach` over as `{table, column}`, not as a table
         name — a fixture that used the friendlier string is what let
         "[object Object]" reach the page unnoticed. */
      wouldReach: { table: 't_trans', column: 'order_id' },
      reason: 'not confirmed',
    },
  ],
  warnings: [{ code: 'depth_limit', message: 'stopped at depth 1' }],
  stoppedAt: [{ table: 't_trans', reason: 'the value is not there' }],
})
check('renderer: a trace names where it started', walked.includes('trace t_order.id'), walked)
check('renderer: a trace counts the tables it reached', walked.includes('2 table(s) hit'), walked)
check('renderer: every step is a numbered line', walked.includes('1. t_order.id') && walked.includes('2. t_trans.order_id'), walked)
check('renderer: a broken step says the chain stops there', walked.includes('the chain stops here'), walked)
check('renderer: a step names the edge it followed', walked.includes('fk · confirmed'), walked)
check('renderer: an unfollowed pending edge is reported, not walked', walked.includes('was not followed'), walked)
/* The card is the other renderer for the same field, and it reads it as the
   object the server sends. A string fixture here said nothing about that. */
const tracePendingCard = source.slice(source.indexOf('const renderTrace = () =>'), source.indexOf('const renderTrace = () =>') + 40000)
check(
  'trace page: an unfollowed edge names the object it would reach',
  /const reach = item\.wouldReach \|\| null/.test(tracePendingCard) &&
    /reach && reach\.table \? `\$\{reach\.table\}\.\$\{reach\.column \|\| '—'\}`/.test(tracePendingCard) &&
    !/\$\{item\.wouldReach\}/.test(source),
)
check('renderer: warnings and stop reasons are listed', walked.includes('warning [depth_limit]') && walked.includes('stopped at t_trans'), walked)
check('renderer: the traced value is never printed', !walked.includes('A001'), walked)

// A multi-schema source keeps the same table name in two schemas at once. A
// rendered walk that dropped the schema would say `customer.id` for both, which
// reads as if one table had been walked twice — so the schema travels with every
// name the reader is shown, on both ends of an edge and on the entry point.
const walkedTwoSchemas = renderResult({
  ok: true,
  value: '1',
  direction: 'both',
  elapsedMs: 9,
  entry: { table: 'customer', column: 'id', schema: 'archive', picked: true, candidates: [] },
  summary: { tablesHit: 2, tablesVisited: 2, rowsRead: 2, steps: 2, depthReached: 1 },
  steps: [
    {
      index: 1,
      depth: 0,
      table: 'customer',
      schema: 'archive',
      condition: { column: 'id', operator: 'in', binds: ['1'], extra: null },
      rows: 1,
      truncated: false,
      status: 'hit',
      edge: null,
      sample: { columns: ['id'], rows: [[1]] },
      note: null,
    },
    {
      index: 2,
      depth: 1,
      table: 'sales_order',
      schema: 'archive',
      condition: { column: 'customer_id', operator: 'in', binds: ['1'], extra: null },
      rows: 1,
      truncated: false,
      status: 'hit',
      edge: {
        source: 'fk',
        status: 'trusted',
        from: { table: 'sales_order', column: 'customer_id', schema: 'archive' },
        to: { table: 'customer', column: 'id', schema: 'archive' },
      },
      sample: { columns: ['id'], rows: [[1]] },
      note: null,
    },
  ],
  pending: [
    {
      edge: {
        from: { table: 'sales_order', column: 'customer_id', schema: 'sales' },
        to: { table: 'customer', column: 'id', schema: 'sales' },
        status: 'pending',
      },
      wouldReach: { table: 'customer', column: 'id' },
      reason: 'not confirmed',
    },
  ],
  outside: [{ table: 'sales_order', schema: 'sales', rows: 5, reason: 'outside the scene' }],
  warnings: [],
  stoppedAt: [],
})
check('renderer: a two-schema entry names its schema', walkedTwoSchemas.includes('trace archive.customer.id'), walkedTwoSchemas)
check(
  'renderer: a two-schema step keeps its schema',
  walkedTwoSchemas.includes('1. archive.customer.id') && walkedTwoSchemas.includes('2. archive.sales_order.customer_id'),
  walkedTwoSchemas,
)
check(
  'renderer: a pending edge keeps the schema on both ends',
  walkedTwoSchemas.includes('sales.sales_order.customer_id -> sales.customer.id'),
  walkedTwoSchemas,
)
check(
  'renderer: an out-of-scene table keeps its schema',
  walkedTwoSchemas.includes('outside the scene (not walked): sales.sales_order'),
  walkedTwoSchemas,
)

// A single-schema answer must not grow `public.` in front of every line: the
// field is absent, not empty, and the old text is exactly what the reader saw.
const walkedOneSchema = renderResult({
  ok: true,
  value: '1',
  direction: 'down',
  elapsedMs: 3,
  entry: { table: 'customer', column: 'id', picked: true, candidates: [] },
  summary: { tablesHit: 1, tablesVisited: 1, rowsRead: 1, steps: 1, depthReached: 0 },
  steps: [
    {
      index: 1,
      depth: 0,
      table: 'customer',
      schema: null,
      condition: { column: 'id', operator: 'in', binds: ['1'], extra: null },
      rows: 1,
      truncated: false,
      status: 'hit',
      edge: null,
      sample: { columns: ['id'], rows: [[1]] },
      note: null,
    },
  ],
  pending: [],
  warnings: [],
  stoppedAt: [],
})
check(
  'renderer: a schema-less step reads exactly as before',
  walkedOneSchema.includes('trace customer.id') && walkedOneSchema.includes('1. customer.id') && !walkedOneSchema.includes('.customer'),
  walkedOneSchema,
)

// A scene result is read before a question is asked: the agent sees the tables,
// the joins among them and the members with no join at all.
const sceneListing = renderResult({
  ok: true,
  datasource: 'shop',
  scenes: [
    {
      id: 's_a9aa88',
      name: 'order to cash',
      note: 'the demo path',
      tableCount: 3,
      tables: ['sales_order', 'order_item', 'payment'],
      edges: [{ id: 'e_1', from: { table: 'payment', column: 'order_no' }, to: { table: 'sales_order', column: 'order_no' }, status: 'confirmed' }],
      isolated: ['order_item'],
    },
  ],
  total: 1,
})
check('renderer: a scene list is named and counted', sceneListing.includes('1 scene(s)') && sceneListing.includes('order to cash'), sceneListing)
check('renderer: a scene shows its confirmed joins', sceneListing.includes('payment.order_no -> sales_order.order_no') && sceneListing.includes('[confirmed]'), sceneListing)
check('renderer: a scene names its stranded members', sceneListing.includes('no join reaches: order_item'), sceneListing)
check('renderer: a scene result teaches the agent how to use it', sceneListing.includes('pass the scene name as `scene` to trace_by_key'), sceneListing)
check(
  'renderer: an empty scene list says what to do instead',
  renderResult({ ok: true, datasource: 'shop', scenes: [], total: 0 }).includes('trace the whole graph'),
)

// A scene may hold the same table name in two schemas. Its joins and its keys
// have to be read per schema, or the listing says `customer -> sales_order` for
// both books and the agent cannot tell which one a trace will walk.
const sceneTwoSchemas = renderResult({
  ok: true,
  datasource: 'shop',
  scenes: [
    {
      id: 's_1',
      name: 'both books',
      tableCount: 4,
      tables: ['sales.sales_order', 'sales.customer', 'archive.sales_order', 'archive.customer'],
      edges: [
        {
          id: 'e_1',
          from: { table: 'sales_order', column: 'customer_id', schema: 'sales' },
          to: { table: 'customer', column: 'id', schema: 'sales' },
          status: 'confirmed',
        },
        {
          id: 'e_2',
          from: { table: 'sales_order', column: 'customer_id', schema: 'archive' },
          to: { table: 'customer', column: 'id', schema: 'archive' },
          status: 'confirmed',
        },
      ],
      isolated: [],
      stages: [{ name: 'Order', table: 'sales_order', schema: 'sales', locate: 'edge' }],
      aliases: { order_no: [{ table: 'sales_order', column: 'order_no', schema: 'sales' }] },
      inputAlias: 'order_no',
      costly: [{ table: 'customer', column: 'id', schema: 'archive', rowEstimate: 9000, reason: 'no index' }],
    },
  ],
  total: 1,
})
check(
  'renderer: a scene reports each schema its joins live in',
  sceneTwoSchemas.includes('sales.sales_order.customer_id -> sales.customer.id') &&
    sceneTwoSchemas.includes('archive.sales_order.customer_id -> archive.customer.id'),
  sceneTwoSchemas,
)
check(
  'renderer: a scene spells the schema on its stages, keys and costly joins',
  sceneTwoSchemas.includes('Order (sales.sales_order, edge)') &&
    sceneTwoSchemas.includes('business key order_no [input]: sales.sales_order.order_no') &&
    sceneTwoSchemas.includes('costly join: archive.customer.id'),
  sceneTwoSchemas,
)

// Item 15: the agent-facing renderer must surface stages, weak matches, out-of-
// scene hits and the ids of refused scans — but never the traced key value or a
// whole sample row.
const staged = renderResult({
  ok: true,
  value: 'SO-SECRET-9931',
  direction: 'both',
  elapsedMs: 20,
  entry: { table: 'sales_order', column: 'order_no', picked: true, candidates: [] },
  summary: { tablesHit: 2, steps: 1, depthReached: 1, needsConfirm: 2 },
  steps: [{ index: 1, depth: 0, table: 'sales_order', condition: { column: 'order_no', operator: 'in', binds: ['SO-SECRET-9931'] }, rows: 1, status: 'hit', edge: null, sample: { columns: ['order_no'], rows: [['SO-SECRET-9931']] } }],
  stages: {
    mode: 'scene',
    scene: 'order to cash',
    rows: [
      { stage: 'Order', table: 'sales_order', locate: 'edge', found: 1, status: 'ok', display: { order_no: 'SO-SECRET-9931' } },
      { stage: 'Payment', table: 'payment', locate: 'alias', found: 2, status: 'paid', pendingConfirm: true, amount: '42.50' },
    ],
    other: [],
    weak: [{ stage: 'Refund', table: 'refund', locate: 'weak', found: 1, weak: true, matchRule: 'Order.created_at same day refund.at', inTruncated: true }],
  },
  outside: [{ table: 'audit_event', rows: 20, reason: 'outside the scene' }],
  confirmTargets: [
    { table: 'payment', column: 'order_no', edge: 'alias:abc123', rowEstimate: 5000000, reason: 'no index' },
    { table: 'refund', column: 'at', edge: 'weak:def456', rowEstimate: 9000000, reason: 'no index' },
  ],
  warnings: [],
  stoppedAt: [],
})
check('renderer: stage rows are named in business order', staged.includes('Order') && staged.includes('Payment') && staged.indexOf('Order') < staged.indexOf('Payment'), staged)
check('renderer: a stage says how it was located', staged.includes('alias') && staged.includes('edge'), staged)
check('renderer: a weak stage shows its match rule', staged.includes('same day') && staged.includes('weak'), staged)
check('renderer: a pending stage is marked, not a zero', staged.includes('pending') && !/Payment[\s\S]{0,80}0 row/.test(staged), staged)
check('renderer: refused scans list their query ids', staged.includes('alias:abc123') && staged.includes('weak:def456'), staged)
check('renderer: out-of-scene hits are named', staged.includes('audit_event') && staged.includes('outside'), staged)
check('renderer: a few sample cells are shown', staged.includes('42.50'), staged)
check('renderer: the traced key never leaks into text', !staged.includes('SO-SECRET-9931'), staged)

const sceneRich = renderResult({
  ok: true,
  datasource: 'shop',
  total: 1,
  scenes: [{
    name: 'order to cash', note: 'demo', tables: ['sales_order', 'payment'], tableCount: 2,
    edges: [],
    isolated: [],
    stages: [{ name: 'Order', table: 'sales_order', locate: 'alias' }],
    aliases: { serial: [{ table: 'sales_order', column: 'order_no' }] },
    inputAlias: 'serial',
    weakMatch: [{ fromStage: 'Order', fromColumn: 'created_at', toColumn: 'payment.paid_at', op: 'same_day' }],
    costly: [{ table: 'payment', column: 'paid_at', rowEstimate: 9000000, reason: 'no index' }],
  }],
})
check('renderer: a scene lists its stages, keys and weak links', sceneRich.includes('Order') && sceneRich.includes('serial') && sceneRich.includes('same_day'), sceneRich)
check('renderer: a scene names its costly joins', sceneRich.includes('payment.paid_at') && sceneRich.includes('no index'), sceneRich)

// The audit card may hold entries from earlier days, so a bare clock is not enough.
const clock = localClock('2026-11-09T11:29:38.782Z')
check('audit clock carries the date', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(clock), clock)
const stamp = localStamp('2026-11-09T11:29:38.782Z')
check('audit stamp appends the zone', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC[+-]\d{2}:\d{2}$/.test(stamp), stamp)
check('audit clock survives a malformed stamp', localClock('not-a-date') === 'not-a-date', localClock('not-a-date'))

// One builder owns the query string, so the four parameters cannot disagree
// about how they are spelled and an empty filter is never sent as "".
const { auditParams } = mod.__test
const bare = auditParams({ query: '', outcome: '', client: '' }, 24, 12)
check('audit request: bare filters send only paging', bare === 'limit=12&offset=24', bare)
const full = auditParams({ query: 'boom', outcome: 'failed', client: 'panel' }, 0, 12)
check('audit request: a query is url-encoded and carried', full === 'limit=12&offset=0&query=boom&outcome=failed&client=panel', full)
const spaced = auditParams({ query: 'select 1 from "t"', outcome: '', client: '' }, 0, 12)
check('audit request: the query survives encoding', spaced.includes('query=select+1+from+%22t%22') || spaced.includes('query=select%201%20from%20%22t%22'), spaced)

// The pager numbers its pages the way every list with more than a handful does:
// first and last always drawn, one page either side of the one you are on, and
// an ellipsis for anything further. A gap of exactly one page is drawn as that
// page instead — an ellipsis whose only job is to hide one number costs a click
// to learn nothing.
const { auditPageItems } = mod.__test
const itemShape = (items) => items.map((item) => (item.kind === 'page' ? String(item.page) : item.direction === -1 ? '…<' : '…>')).join(' ')
check('audit pager list: a single page is one button', itemShape(auditPageItems(1, 1)) === '1', itemShape(auditPageItems(1, 1)))
check('audit pager list: seven pages all fit, so none is folded', itemShape(auditPageItems(4, 7)) === '1 2 3 4 5 6 7', itemShape(auditPageItems(4, 7)))
check('audit pager list: eight pages fold the far end away', itemShape(auditPageItems(1, 8)) === '1 2 …> 8', itemShape(auditPageItems(1, 8)))
check('audit pager list: the middle keeps one page either side', itemShape(auditPageItems(6, 68)) === '1 …< 5 6 7 …> 68', itemShape(auditPageItems(6, 68)))
check('audit pager list: the first page draws its own neighbours', itemShape(auditPageItems(1, 68)) === '1 2 …> 68', itemShape(auditPageItems(1, 68)))
check('audit pager list: the last page draws its own neighbours', itemShape(auditPageItems(68, 68)) === '1 …< 67 68', itemShape(auditPageItems(68, 68)))
check('audit pager list: a one-page gap is shown, not folded', itemShape(auditPageItems(4, 20)) === '1 2 3 4 5 …> 20', itemShape(auditPageItems(4, 20)))
check('audit pager list: every drawable item is unique', auditPageItems(6, 68).filter((i) => i.kind === 'page').length === new Set(auditPageItems(6, 68).filter((i) => i.kind === 'page').map((i) => i.page)).size)

// Every visible page number, every ellipsis, and both arrows are pressed here
// and what they ask for is recorded. Matching the markup could not tell a
// "previous" wired to the forward step from a correct one — both say
// `onClick: auditPrev` if the callbacks themselves are swapped — so the strip
// is rendered and its buttons are actually pressed.
const { AuditPager } = mod.__test
const pagerShape = (items) => itemShape(items)
function pressPager(state) {
  const calls = []
  const tree = AuditPager({
    t: (key) => key,
    auditPage: state.page,
    auditPages: state.pages,
    auditBusy: state.busy === true,
    auditHasPrev: state.page > 1,
    auditHasNext: state.page < state.pages,
    auditPrev: () => calls.push({ kind: 'prev' }),
    auditNext: () => calls.push({ kind: 'next' }),
    auditGo: (page) => calls.push({ kind: 'go', page }),
    auditJumpGap: (direction) => calls.push({ kind: 'gap', direction }),
  })
  const buttons = collect(tree, (node) => node.type === 'button')
  const label = (node) => texts(node).join('')
  const byClass = (cls) => buttons.find((node) => String((node.props || {}).className || '').split(' ').includes(cls))
  const press = (node) => {
    calls.length = 0
    node.props.onClick()
    return calls.slice()
  }
  return { tree, buttons, label, byClass, press }
}

{
  const middle = pressPager({ page: 34, pages: 67 })
  const prev = middle.byClass('dbmcp-audit-prev')
  const next = middle.byClass('dbmcp-audit-next')
  check('pager driven: both arrows are drawn', Boolean(prev && next))
  check('pager driven: the back arrow asks for the previous page', JSON.stringify(middle.press(prev)) === '[{"kind":"prev"}]', JSON.stringify(middle.press(prev)))
  check('pager driven: the forward arrow asks for the next page', JSON.stringify(middle.press(next)) === '[{"kind":"next"}]', JSON.stringify(middle.press(next)))
  check('pager driven: neither arrow is disabled mid-list', prev.props.disabled !== true && next.props.disabled !== true)

  /* A page number is a button that names itself in the call it makes; the page
     on screen is not a button at all, so pressing it is impossible. */
  const numbers = middle.buttons.filter((node) => String(node.props.className) === 'dbmcp-audit-page-btn')
  check('pager driven: the other pages are buttons', numbers.length > 0)
  for (const node of numbers) {
    const wanted = Number(middle.label(node))
    const calls = middle.press(node)
    check(`pager driven: page ${wanted} asks for page ${wanted}`, calls.length === 1 && calls[0].kind === 'go' && calls[0].page === wanted, JSON.stringify(calls))
  }
  const current = collect(middle.tree, (node) => node.type === 'span' && String((node.props || {}).className || '').includes('is-current'))
  check('pager driven: the page on screen is a label, not a button', current.length === 1 && middle.label(current[0]) === '34')
  check('pager driven: the label is marked for a screen reader', current.length === 1 && current[0].props['aria-current'] === 'page')
  /* A label that answers a click is a button wearing a label's clothes: it
     would reload the page the reader is already looking at. */
  check('pager driven: pressing the current page does nothing', current.length === 1 && typeof current[0].props.onClick !== 'function')

  /* The two ellipses do opposite things. Sending both the same direction is the
     bug this pair exists to catch; a shared spoken label is the second half. */
  const gaps = middle.buttons.filter((node) => String(node.props.className).includes('is-gap'))
  check('pager driven: a middle page draws both ellipses', gaps.length === 2)
  const backGap = gaps.find((node) => middle.press(node)[0].direction === -1)
  const forwardGap = gaps.find((node) => middle.press(node)[0].direction === 1)
  check('pager driven: one ellipse steps back, the other steps forward', Boolean(backGap && forwardGap))
  check('pager driven: the ellipses do not share a spoken label', Boolean(backGap && forwardGap) && backGap.props['aria-label'] !== forwardGap.props['aria-label'])
  check('pager driven: the spoken labels are the two gap hints', backGap?.props['aria-label'] === 'audit.gapHintBack' && forwardGap?.props['aria-label'] === 'audit.gapHint', `${backGap?.props['aria-label']} / ${forwardGap?.props['aria-label']}`)

  /* Both ends stop rather than wrap. */
  const first = pressPager({ page: 1, pages: 67 })
  check('pager driven: the first page disables the back arrow', first.byClass('dbmcp-audit-prev').props.disabled === true)
  check('pager driven: the first page still allows the forward arrow', first.byClass('dbmcp-audit-next').props.disabled !== true)
  const last = pressPager({ page: 67, pages: 67 })
  check('pager driven: the last page disables the forward arrow', last.byClass('dbmcp-audit-next').props.disabled === true)
  check('pager driven: the last page still allows the back arrow', last.byClass('dbmcp-audit-prev').props.disabled !== true)

  /* While a page is out, every way of moving is refused, so a double click
     cannot queue two reads whose answers would race each other. */
  const busy = pressPager({ page: 34, pages: 67, busy: true })
  const busyButtons = busy.buttons
  check('pager driven: a busy strip refuses every button', busyButtons.length > 0 && busyButtons.every((node) => node.props.disabled === true), String(busyButtons.filter((n) => n.props.disabled !== true).length))
}

// The folding rule across every page count that can fold, not just the seven
// hand-picked ones: first and last always drawn, the page on screen and one
// either side always drawn, and no page number ever appears twice.
for (let pages = 2; pages <= 12; pages += 1) {
  const shapes = []
  const problems = []
  for (let page = 1; page <= pages; page += 1) {
    const items = auditPageItems(page, pages)
    const numbers = items.filter((item) => item.kind === 'page').map((item) => item.page)
    const where = `${page}/${pages}`
    shapes.push(`${where}: ${itemShape(items)}`)
    if (!numbers.includes(1) || !numbers.includes(pages)) problems.push(`${where}: ends missing`)
    if (!numbers.includes(page)) problems.push(`${where}: current page missing`)
    if (numbers.length !== new Set(numbers).size) problems.push(`${where}: repeated number`)
    if (!numbers.every((n, i) => i === 0 || n > numbers[i - 1])) problems.push(`${where}: out of order`)
    /* An ellipsis must stand for at least two pages: one that hides exactly one
       number turns one click into two and teaches nothing. */
    items.forEach((item, i) => {
      if (item.kind !== 'gap') return
      const before = items.slice(0, i).filter((x) => x.kind === 'page').map((x) => x.page)
      const after = items.slice(i + 1).filter((x) => x.kind === 'page').map((x) => x.page)
      const left = before.length ? before[before.length - 1] : 0
      const right = after.length ? after[0] : pages + 1
      if (right - left - 1 < 2) problems.push(`${where}: ellipsis hides one page`)
      /* A direction is what the button will do, so it has to agree with where
         the gap sits: a back gap left of the page on screen, a forward one right. */
      const agrees = item.direction === -1 ? before.every((n) => n < page) : after.every((n) => n > page)
      if (!agrees) problems.push(`${where}: ellipsis points the wrong way`)
    })
  }
  check(`pager fold ${pages} pages: every page keeps ends, an ordered current page and a truthful ellipsis`, problems.length === 0, problems.join('; ') || shapes.join(' | '))
}

// The list strip classifies rows by their last stored probe, so the classifier
// has to treat "never probed" and "probe ok" very differently from a failure.
const { kindBadge, probeFailed, sourceMatches, probeReport, reportTarget } = mod.__test
const { sectionOrder } = mod.__test
const looseRow = [{ id: 'sq', name: 'Chinook', kind: 'sqlite', group: '' }]
const groupedRow = [{ id: 'pg', name: 'pg', kind: 'postgres', group: 'docker' }]
check('sections: the ungrouped filter still finds its rows', sectionOrder(['docker'], looseRow, true).join('|') === '')
check(
  'sections: a filtered group list drops empty groups',
  sectionOrder(['docker', 'staging'], groupedRow, true).join('|') === 'docker',
)
check(
  'sections: the whole list keeps every group plus ungrouped',
  sectionOrder(['docker'], groupedRow, false).join('|') === 'docker|',
)
// Dropping a block of checked rows: the block lands whole, in its own order.
const { reorderForDrop } = mod.__test
check(
  'drag: a single row lands above its target',
  reorderForDrop(['a', 'b', 'c', 'd'], ['d'], 'b', false).join('|') === 'a|d|b|c',
  reorderForDrop(['a', 'b', 'c', 'd'], ['d'], 'b', false).join('|'),
)
check(
  'drag: landing after a row puts it below',
  reorderForDrop(['a', 'b', 'c', 'd'], ['a'], 'c', true).join('|') === 'b|c|a|d',
  reorderForDrop(['a', 'b', 'c', 'd'], ['a'], 'c', true).join('|'),
)
check(
  'drag: a checked block moves together and keeps its order',
  reorderForDrop(['a', 'b', 'c', 'd', 'e'], ['b', 'd'], 'a', true).join('|') === 'a|b|d|c|e',
  reorderForDrop(['a', 'b', 'c', 'd', 'e'], ['b', 'd'], 'a', true).join('|'),
)
check(
  'drag: the row under the cursor is not moved twice',
  reorderForDrop(['a', 'b', 'c'], ['a', 'b'], 'b', false).join('|') === 'a|b|c',
  reorderForDrop(['a', 'b', 'c'], ['a', 'b'], 'b', false).join('|'),
)
check(
  'drag: dragging the only checked row is a plain reorder',
  reorderForDrop(['a', 'b'], ['a'], 'b', true).join('|') === 'b|a',
  reorderForDrop(['a', 'b'], ['a'], 'b', true).join('|'),
)

check('status: a failed probe is a failure', probeFailed({ lastProbe: { ok: false } }) === true)
check('status: a healthy probe is not a failure', probeFailed({ lastProbe: { ok: true } }) === false)
check('status: an untested source is not a failure', probeFailed({}) === false)

const mysqlReport = probeReport(
  {
    id: 'mysql',
    name: 'mysql',
    kind: 'mysql',
    target: '127.0.0.1:3306 / demo',
    readOnly: false,
    lastProbe: { ok: false, message: 'MySQL connection failed: (2003, ...)', at: '2026-11-09T13:41:06.000Z' },
  },
  { name: 'dsh-db-mcp', version: '0.7.5' },
)
check('report: the target loses the spaces around the slash', reportTarget({ target: '127.0.0.1:3306 / demo' }) === '127.0.0.1:3306/demo', JSON.stringify(reportTarget({ target: '127.0.0.1:3306 / demo' })))
check('report: a file target is left alone', reportTarget({ target: 'C:\\data\\app.db' }) === 'C:\\data\\app.db')
check('report: the target line is the compact form', mysqlReport.includes('target: 127.0.0.1:3306/demo'), mysqlReport)
check('report: it carries the error verbatim', mysqlReport.includes('error: MySQL connection failed: (2003, ...)'), mysqlReport)
check('report: it carries the plugin version', mysqlReport.includes('plugin: dsh-db-mcp 0.7.5'), mysqlReport)
check('report: it carries the source id once', mysqlReport.split('\n').filter((line) => line.startsWith('id: ')).length === 1, mysqlReport)
const pgBadge = kindBadge('postgres')
check('status: engine badge keeps its brand colour', pgBadge.label === 'PG' && pgBadge.color === '#336791', JSON.stringify(pgBadge))
const oddBadge = kindBadge('duckdb')
check('status: unknown engines still get a badge', oddBadge.label === 'DU' && typeof oddBadge.color === 'string', JSON.stringify(oddBadge))

// The identifier is what MCP tools take as `datasource`, so the row shows it as
// a labelled chip that copies the bare id — not a tail on the target string.
const { IdChip } = mod.__test
let copiedArg = null
const idChip = IdChip({ t, id: 'chinook', copied: false, onCopy: (value) => { copiedArg = value } })
check('id chip: labelled with its own key', texts(idChip).includes('sources.idChip'), texts(idChip).join('|'))
check('id chip: carries the identifier verbatim', texts(idChip).includes('chinook'), texts(idChip).join('|'))
check(
  'id chip: the tooltip names the datasource role',
  String(idChip.props.title).includes('sources.idChipHint') && String(idChip.props.title).includes('chinook'),
  String(idChip.props.title),
)
idChip.props.onClick({ stopPropagation: noop })
check('id chip: a click copies the bare id', copiedArg === 'chinook', String(copiedArg))
const copiedIdChip = IdChip({ t, id: 'chinook', copied: true, onCopy: noop })
check(
  'id chip: the copied state is visible',
  /is-copied/.test(String(copiedIdChip.props.className)) && texts(copiedIdChip).includes('✓'),
  String(copiedIdChip.props.className),
)
check('id chip: an empty id renders nothing', IdChip({ t, id: '', onCopy: noop }) === null)
const sample = { name: 'mysql', id: 'mysql', kind: 'mysql', target: '127.0.0.1:3306 / demo', group: 'docker', lastProbe: { ok: false, message: 'WinError 10061' } }
check('status: search matches the name', sourceMatches(sample, 'mys') === true)
check('status: search matches the target', sourceMatches(sample, '3306') === true)
check('status: search matches the probe message', sourceMatches(sample, '10061') === true)
check('status: search drops non-matches', sourceMatches(sample, 'oracle') === false)
check('status: an empty search keeps everything', sourceMatches(sample, '   ') === true)

const { StatusStrip } = mod.__test
const stripTree = render('status strip', () =>
  StatusStrip({
    t,
    data: { mcp: { phase: 'ready' }, plugin: { version: '0.7.5' } },
    sources: [
      { id: 'pg', name: 'PostgreSQL demo', kind: 'postgres', group: 'docker', lastProbe: { ok: true } },
      { id: 'my', name: 'mysql', kind: 'mysql', group: 'docker', lastProbe: { ok: false, message: 'WinError 10061' } },
      { id: 'sq', name: 'Chinook', kind: 'sqlite', group: '', lastProbe: { ok: true } },
    ],
    failedSources: [{ id: 'my', name: 'mysql' }],
    groupNames: ['docker'],
    filter: 'all',
    setFilter: noop,
    query: '',
    setQuery: noop,
  }),
)
if (stripTree) {
  const chips = collect(stripTree, (node) => node.type === 'button' && String(node.props.className).startsWith('dbmcp-chip'))
  const labelOf = (chip) => String((chip.children || []).find((child) => typeof child === 'string') || '')
  const countOf = (chip) =>
    String(
      ((chip.children || []).filter((child) => child && typeof child === 'object' && /dbmcp-chip-count/.test(String(child.props.className)))[0] || { children: [] })
        .children[0] || '',
    )
  const labels = chips.map(labelOf)
  check('strip: one chip per group plus all and failures', labels.join('|') === 'filter.all|docker|group.unassigned|filter.failed', labels.join('|'))
  check(
    'strip: chips carry counts',
    chips.map(countOf).join(',') === '3,2,1,1',
    chips.map(countOf).join(','),
  )
  check('strip: the failure chip is flagged', /is-warn/.test(String(chips[3].props.className)))
  /* `is-active` is a colour; a screen reader has nothing to announce without
     `aria-pressed`, and the chips are the list's only filter control. */
  check(
    'strip: only the chosen chip is pressed',
    chips.map((chip) => chip.props['aria-pressed']).join(',') === 'true,false,false,false',
    chips.map((chip) => String(chip.props['aria-pressed'])).join(','),
  )
  const labelsText = texts(stripTree)
  check('strip: reports the failure count', labelsText.includes('status.failing'), labelsText.join('|'))
  // Totals, healthy and failing live inside one outlined pill, not three loose spans.
  const stats = collect(stripTree, (node) => node.props.className === 'dbmcp-stats')
  const statParts = stats.length === 1 ? collect(stats[0], (node) => /dbmcp-stat( |$)/.test(String(node.props.className)) && !/sep/.test(String(node.props.className))) : []
  check('strip: the three counters share one pill', statParts.length === 3, `stats=${stats.length} parts=${statParts.length}`)
  check('strip: search box present', collect(stripTree, (node) => node.type === 'input').length === 1)
  // The masthead already carries the version, so the strip must not repeat it.
  const versionPill = collect(stripTree, (node) => node.props.className === 'dbmcp-pill')
  check('strip: no repeated version pill', versionPill.length === 0, `got ${versionPill.length}`)
}

/* The failure chip has to outlive the last failure: the filter is a remembered
   value, so a reader who chose "failing" and then watched the source recover was
   left with an empty list, no pressed chip and nothing to click off. The chip
   stays while it is the chosen filter, carrying an honest zero. */
const recoveredTree = render('status strip recovered', () =>
  StatusStrip({
    t,
    data: { mcp: { phase: 'ready' }, plugin: { version: '0.7.5' } },
    sources: [{ id: 'pg', name: 'PostgreSQL demo', kind: 'postgres', group: '', lastProbe: { ok: true } }],
    failedSources: [],
    groupNames: [],
    filter: 'failed',
    setFilter: noop,
    query: '',
    setQuery: noop,
  }),
)
if (recoveredTree) {
  const chips = collect(recoveredTree, (node) => node.type === 'button' && String(node.props.className).startsWith('dbmcp-chip'))
  const failedChip = chips[chips.length - 1]
  check('strip: the failure chip stays while it is the chosen filter', chips.length === 3, `chips=${chips.length}`)
  check(
    'strip: the kept failure chip is still pressed',
    failedChip && failedChip.props['aria-pressed'] === true && String(failedChip.props.className).includes('is-active'),
    String(failedChip && failedChip.props.className) + ' ' + String(failedChip && failedChip.props['aria-pressed']),
  )
  check(
    'strip: the kept failure chip counts zero',
    String(((failedChip.children || []).filter((child) => child && typeof child === 'object' && /dbmcp-chip-count/.test(String(child.props.className)))[0] || { children: [] }).children[0]) === '0',
    JSON.stringify(chips.map((chip) => texts(chip).join(''))),
  )
}
const unfilteredTree = render('status strip recovered unfiltered', () =>
  StatusStrip({
    t,
    data: { mcp: { phase: 'ready' }, plugin: { version: '0.7.5' } },
    sources: [{ id: 'pg', name: 'PostgreSQL demo', kind: 'postgres', group: '', lastProbe: { ok: true } }],
    failedSources: [],
    groupNames: [],
    filter: 'all',
    setFilter: noop,
    query: '',
    setQuery: noop,
  }),
)
if (unfilteredTree) {
  const chips = collect(unfilteredTree, (node) => node.type === 'button' && String(node.props.className).startsWith('dbmcp-chip'))
  const labels = chips.map((chip) => String((chip.children || []).find((child) => typeof child === 'string') || ''))
  check(
    'strip: a healthy registry shows no failure chip',
    !labels.includes('filter.failed'),
    labels.join('|'),
  )
}

/* A long list of failures must not widen the counters pill. Five failing sources
   used to spell every name out, pushing the pill past the card edge and out of
   the page; three names plus a remainder keep it inside, and the tooltip still
   carries the whole list. */
const manyFailures = ['gauss-sample', 'record', 'trace-demo', 'docker-oracle (FREE)', 'postgres'].map((name, i) => ({
  id: 'f' + i,
  name,
}))
const { failedNamesLabel, failedNameList, FAILING_NAMES_SHOWN } = mod.__test
// `t` here is the identity, so the two placeholder templates are spelled out
// the way the English dictionary spells them.
const tTemplate = (key) =>
  ({ 'status.failingNames': '({names})', 'status.failingMore': '{names} +{n} more' })[key] || key
check('strip: at most three names are shown', FAILING_NAMES_SHOWN === 3, String(FAILING_NAMES_SHOWN))
check(
  'strip: a short list is spelled out in full',
  failedNamesLabel(tTemplate, manyFailures.slice(0, 3)) === '(gauss-sample, record, trace-demo)',
  failedNamesLabel(tTemplate, manyFailures.slice(0, 3)),
)
check(
  'strip: a long list keeps three names and counts the rest',
  failedNamesLabel(tTemplate, manyFailures) === '(gauss-sample, record, trace-demo +2 more)',
  failedNamesLabel(tTemplate, manyFailures),
)
check('strip: no names renders an empty list, not "undefined"', failedNameList([]).join() === '', failedNameList([]).join())
check(
  'strip: a source with no name falls back to its id',
  failedNameList([{ id: 'only-id' }]).join() === 'only-id',
  failedNameList([{ id: 'only-id' }]).join(),
)
const manyTree = render('status strip many failures', () =>
  StatusStrip({
    t: tTemplate,
    data: { mcp: { phase: 'ready' }, plugin: { version: '0.7.5' } },
    sources: manyFailures.map((source) => ({ ...source, kind: 'postgres', lastProbe: { ok: false, message: 'timed out' } })),
    failedSources: manyFailures,
    groupNames: [],
    filter: 'all',
    setFilter: noop,
    query: '',
    setQuery: noop,
  }),
)
if (manyTree) {
  const errorStat = collect(manyTree, (node) => /dbmcp-stat[^ ]* is-error/.test(String(node.props.className)))[0]
  check('strip: the failure counter exists with many failures', Boolean(errorStat))
  // The whole list stays reachable even when only three names are drawn.
  check(
    'strip: the tooltip carries every failing name',
    String(errorStat && errorStat.props.title) ===
      'gauss-sample, record, trace-demo, docker-oracle (FREE), postgres',
    String(errorStat && errorStat.props.title),
  )
  const manyText = texts(manyTree).join('|')
  check('strip: the drawn text stops after three names', manyText.includes('trace-demo +2 more'), manyText)
  check('strip: the drawn text never lists the fourth name', !manyText.includes('docker-oracle (FREE)'), manyText)
}

/* A configuration error used to be invisible until somebody pressed Test. The
   banner says it on the first paint, in the viewer's language, and a name in it
   opens that source — the same click the row would have taken. */
const { ProblemsCard, problemText } = mod.__test
check('problems: an error code has a translated line', problemText(t, { level: 'error', code: 'database.missing' }) === 'problem.databaseMissing')
check('problems: an unknown code falls back to the message', problemText(t, { code: 'future.thing', message: 'raw text' }) === 'raw text')

/* Failure envelopes. The backend answers in English because the agent reads the
 * same string, so the panel translates the code and keeps the sentence beside
 * it. These checks pin all three branches: translated, unknown, and no code. */
const { codeText, failureText, messageOf } = mod.__test
/* The dictionary stub returns the key, so a formatted line is recognised by the
 * placeholder pattern being left alone. This variant renders the two slots so
 * the surviving English can be asserted as text. */
const detailT = (key) => (key === 'code.detail' ? '{text} — {detail}' : key)
check('failure: every code this build knows has a translation', codeText(t, 'db_error') === 'code.dbError')
check('failure: an unfamiliar code translates to nothing, not to its own name', codeText(t, 'future.code') === '')
check(
  'failure: a translated code shows the local sentence with the English detail',
  failureText(detailT, { code: 'db_error', message: 'connection refused', hint: 'raise the timeout' }, '') ===
    'code.dbError — connection refused — raise the timeout',
  failureText(detailT, { code: 'db_error', message: 'connection refused', hint: 'raise the timeout' }, ''),
)
check(
  'failure: a translated code without an English sentence shows the local line alone',
  failureText(t, { code: 'no_edges', message: '' }, '') === 'code.noEdges',
  failureText(t, { code: 'no_edges', message: '' }, ''),
)
check(
  'failure: a graph whose edges all await confirmation is not called empty',
  codeText(t, 'edges_pending') === 'code.edgesPending' && codeText(t, 'no_edges') === 'code.noEdges',
  `${codeText(t, 'edges_pending')} | ${codeText(t, 'no_edges')}`,
)
check(
  'failure: an unknown code keeps the sentence the Host sent',
  failureText(t, { code: 'future.code', message: 'raw text' }, 'fallback') === 'raw text',
  failureText(t, { code: 'future.code', message: 'raw text' }, 'fallback'),
)
check('failure: no code at all falls back to the fallback line', failureText(t, {}, 'fallback') === 'fallback', failureText(t, {}, 'fallback'))
check(
  'failure: an envelope never reaches the screen as [object Object]',
  !failureText(t, { code: 'db_error', message: 'x' }, '').includes('[object Object]'),
)
check('failure: a bare string is passed through', failureText(t, 'plain failure', '') === 'plain failure')
check('failure: messageOf reads an envelope', messageOf({ error: { code: 'x', message: 'inner' } }, 500) === 'inner')
check('failure: messageOf reads a plain string error', messageOf({ error: 'outer' }, 400) === 'outer')
check('failure: messageOf keeps the status when there is no body', messageOf(null, 503) === 'HTTP 503')

/* Two refusals answer with `existingId`, and they mean opposite things. The
 * duplicate one says "this address is already in use, open that row"; the
 * overwrite one says "that id belongs to a source pointing somewhere else".
 * Reading them off the code is the only thing keeping the first sentence from
 * being shown for the second — which is exactly what happened before. */
{
  const formCatch = source.slice(source.indexOf('const payload = (caught && caught.payload) || {}'), source.indexOf('} finally {'))
  check(
    'save form: an overwrite refusal gets its own sentence',
    formCatch.includes("payload.code === 'would_overwrite'") && formCatch.includes("t('form.overwriteRefused')"),
    formCatch.slice(0, 120),
  )
  check(
    'save form: the duplicate sentence is kept for the other case',
    /else if \(existingId\)[\s\S]{0,80}t\('form\.duplicate'\)/.test(formCatch),
  )
  check(
    'save form: the overwrite refusal is translated, not left as a bare key',
    codeText(t, 'would_overwrite') === 'code.wouldOverwrite' &&
      source.includes("'form.overwriteRefused'") &&
      source.indexOf("'form.overwriteRefused'") !== source.lastIndexOf("'form.overwriteRefused'"),
    codeText(t, 'would_overwrite'),
  )
}

/* The overwrite door's answer used to live only in state, which is set on the
 * next render — so the save it immediately triggered still read the old value
 * and came back 409. The answer now travels as an argument. */
{
  const doorRun = source.slice(source.indexOf("kind: 'form-overwrite'"), source.indexOf("kind: 'form-read-only'", source.indexOf("kind: 'form-overwrite'")))
  check(
    'overwrite door: pressing confirm re-submits with the approval in hand',
    /run: \(\) => \{[\s\S]*?submit\(true\)/.test(doorRun),
  )
  /* The writable and DDL doors sit between the two, so the approval has to
     travel through them as well or it is dropped on the way. */
  const wideningDoors = source.slice(source.indexOf('const wasReadOnly'), source.indexOf('const doSubmit'))
  check(
    'overwrite door: the approval survives the two permission doors',
    (wideningDoors.match(/askDdlIfWidening\(overwriteOk\)/g) || []).length === 2 &&
      (wideningDoors.match(/doSubmit\(overwriteOk\)/g) || []).length === 2,
    wideningDoors.match(/askDdlIfWidening\([^)]*\)/g)
      ? wideningDoors.match(/askDdlIfWidening\([^)]*\)/g).join(', ')
      : 'none',
  )
  check(
    'overwrite door: doSubmit accepts the approval',
    /const doSubmit = async \(overwriteOk = false\) =>/.test(source),
  )
  check(
    'overwrite door: the body sends the approval',
    /overwrite: Boolean\(editing\) \|\| overwriteOk === true \|\| overwriteFor === draft\.id\.trim\(\)/.test(source),
  )
}

/* The paste box is a shortcut, not a second copy of the form: a source filled
 * in under "more settings" could be tested but never saved, because the save
 * demanded a connection string the Test button never asked for. */
{
  check('save form: the connection string is only demanded when nothing else says where', /url: !raw\.trim\(\) && incomplete/.test(source), 'gaps.url')
  const submitBlock = source.slice(source.indexOf('const submit = (overwriteOk = false)'), source.indexOf('const wasReadOnly'))
  check(
    'save form: the paste box is not a second required field',
    !/url: !raw\.trim\(\),/.test(submitBlock),
  )
}

check('problems: no report means no banner', ProblemsCard({ t, report: null, onSelect: noop }) === null)
check(
  'problems: warnings alone do not open a banner',
  ProblemsCard({
    t,
    report: { total: 1, errors: 0, warnings: 1, sources: 1, rows: [{ id: 'pg', name: 'pg', level: 'warn', code: 'probe.failed' }] },
    onSelect: noop,
  }) === null,
)

let opened = null
const problemsTree = render('problems banner', () =>
  ProblemsCard({
    t,
    report: {
      total: 2,
      errors: 2,
      warnings: 0,
      sources: 2,
      rows: [
        { id: 'pg', name: 'PostgreSQL demo', level: 'error', code: 'database.missing', message: 'No database is set.' },
        { id: 'ora', name: '', level: 'error', code: 'oracle.target', message: 'Oracle needs a service name or a SID.' },
      ],
    },
    onSelect: (id) => {
      opened = id
    },
  }),
)
if (problemsTree) {
  const list = collect(problemsTree, (node) => node.props.className === 'dbmcp-problems-list')
  check('problems: one row per error', list.length === 1 && (list[0].children[0] || []).length === 2, `rows=${list.length}`)
  const buttons = collect(problemsTree, (node) => node.type === 'button' && node.props.className === 'dbmcp-problem-where')
  check('problems: a name opens its source', buttons.length === 2, `got ${buttons.length}`)
  buttons[0].props.onClick({ stopPropagation: noop })
  check('problems: the click carries the id', opened === 'pg', String(opened))
  check(
    'problems: a nameless source falls back to its id',
    String((buttons[1].children || [])[0]) === 'ora',
    String((buttons[1].children || [])[0]),
  )
  const lines = texts(problemsTree)
  check('problems: the count is in the title', lines.includes('problems.title'), lines.join('|'))
  check('problems: the rows read out in the viewer language', lines.includes('problem.databaseMissing'), lines.join('|'))
}

/* The banner used to sit inside the list tab, so a reader who opened the panel
   on any other step — or was sent to an edit form by the banner itself — lost
   sight of what was wrong with the registry. It now belongs to the page chrome,
   below the tabs and above whatever step is showing, and it has no dismiss
   button: the only thing that clears a line is fixing the source it names. */
/* A problem that belongs to no source — a data source file that will not parse,
   a settings file that will not parse — cannot be fixed by opening a source, so
   it must not offer a button that does nothing. It names the file instead. */
{
  const fileTree = render('file problems', () =>
    ProblemsCard({
      t,
      report: {
        total: 2,
        errors: 2,
        warnings: 0,
        sources: 0,
        rows: [
          { id: null, name: null, level: 'error', code: 'registry.invalid', message: 'invalid JSON in datasources.json' },
          { id: null, name: null, level: 'error', code: 'settings.invalid', message: 'invalid JSON in settings.json' },
        ],
      },
      onSelect: noop,
    }),
  )
  const fileButtons = fileTree
    ? collect(fileTree, (node) => node.type === 'button' && node.props.className === 'dbmcp-problem-where')
    : []
  check('problems: a problem with no source offers no button', fileButtons.length === 0, `got ${fileButtons.length}`)
  const plainLabels = fileTree
    ? collect(fileTree, (node) => node.props.className === 'dbmcp-problem-where is-plain')
    : []
  check('problems: it names the file it is about instead', plainLabels.length === 2, `got ${plainLabels.length}`)
  const fileLines = fileTree ? texts(fileTree) : []
  check(
    'problems: the file name is translated, not the raw path',
    fileLines.includes('problem.whereRegistry') && fileLines.includes('problem.whereSettings'),
    fileLines.join('|'),
  )
  check(
    'problems: the reason is translated too',
    fileLines.includes('problem.registryInvalid'),
    fileLines.join('|'),
  )
}

{
  const banner = /h\(ProblemsCard, \{ t, report: problems, onSelect: openSource \}\)/
  check('problems: the banner is rendered by the page, not one tab', banner.test(source), 'ProblemsCard is not in the chrome')
  check(
    'problems: the banner is not hidden behind the list tab',
    !new RegExp(`tab === 'list' \\? [^\\n]*ProblemsCard`).test(source),
    'the list tab still wraps the banner',
  )
  const card = source.slice(source.indexOf('function ProblemsCard'), source.indexOf('/** Quiet strip above the list'))
  check(
    'problems: the banner cannot be dismissed',
    !/setNotice|onClose|className: 'dbmcp-btn is-small'/.test(card),
    'ProblemsCard grew a close button',
  )
}

/* A stalled connection is not an error — the caller was told the connection did
   not answer and moved on — but one is noise and a number that keeps growing is
   the signature of a datasource that drops connections. So the count gets a row
   of its own on the diagnostics page, and it flags itself only when something is
   still running. */
check(
  'diagnostics: the stalled-connect count has a row of its own',
  source.includes("label: t('diag.connects')"),
  'no diag.connects row',
)
check(
  'diagnostics: a running attempt is flagged, a settled one is not',
  source.includes("className: connectHealth && connectHealth.unfinished ? 'dbmcp-hint is-warn' : 'dbmcp-hint'"),
  'the warn class is not conditional on unfinished',
)
check(
  'diagnostics: the row names both numbers',
  source.includes('n: connectHealth.unfinished') && source.includes('total: connectHealth.abandoned'),
  'the running and cumulative counts are not both passed',
)
check('diagnostics: an idle panel says none rather than zero', source.includes("t('diag.connectsNone')"))


/* The global write switch has moved twice: out of the diagnostics card, then
   off the status strip and into the list card's title row — the row that holds
   the sources it governs. It renders only when the panel hands it a handler. */
const { WriteSwitch } = mod.__test
const writeTree = render('write switch', () => WriteSwitch({ t, allowWrite: true, busy: false, onWrite: noop }))
if (writeTree) {
  const spots = collect(writeTree, (node) => node.props.className === 'dbmcp-list-write')
  check('write switch: it has one home', spots.length === 1, `got ${spots.length}`)
  check('write switch: the on state reads out', texts(writeTree).includes('write.on'), texts(writeTree).join('|'))
  const offTree = WriteSwitch({ t, allowWrite: false, busy: false, onWrite: noop })
  check('write switch: the off state reads out too', texts(offTree).includes('write.off'), texts(offTree).join('|'))
  check(
    'write switch: no switch when the panel has no handler',
    WriteSwitch({ t, allowWrite: true, busy: false }) === null,
  )
  const switchNode = collect(writeTree, (node) => node.type === 'button' && node.props.role === 'switch')[0]
  check(
    'write switch: it is a switch, not a checkbox',
    Boolean(switchNode) && switchNode.props['aria-checked'] === 'true',
    JSON.stringify(switchNode && switchNode.props['aria-checked']),
  )
  const busyTree = WriteSwitch({ t, allowWrite: true, busy: true, onWrite: noop })
  const busyNode = collect(busyTree, (node) => node.type === 'button' && node.props.role === 'switch')[0]
  check('write switch: a busy panel disables it', Boolean(busyNode) && busyNode.props.disabled === true)
}

/* The conversation-limit card answers the same question as the write switch —
   who may touch which data — so it sits on the same page, not on the Tools tab
   where nobody would look for it. It used to vanish when no limit existed, which
   made a feature that only the agent writes invisible until it was already in
   use; the card now always renders and says so in one line. */
const scopesCard = source.slice(source.indexOf('const renderScopes = ()'), source.indexOf('let body'))
check(
  'scopes card: it lives on the data source list',
  /tab !== 'list' \|\| standalone \? null : renderScopes\(\)/.test(source),
)
/* The card describes a conversation DSH narrowed, so a page with no DSH has
   nothing to show there — and the route behind it answers 404 rather than
   letting a hand-written request see an empty list that looks like "no
   limits". */
check('scopes card: the tools tab no longer carries it', !/tab !== 'tools' \? null : renderScopes\(\)/.test(source))
/* A standalone page used to load and then ask for both anyway, so every first
   paint logged two 404s from routes that are working exactly as intended. The
   two reads are now behind the same flag the card is. */
const loadBlock = source.slice(source.indexOf('const load = React.useCallback'), source.indexOf('}, [])', source.indexOf('const load = React.useCallback')))
check(
  'scopes card: a standalone page does not ask for the routes it was refused',
  /const withoutDsh = data\.standalone === true/.test(loadBlock) &&
    /if \(!withoutDsh\) \{\s*\n\s*void apiGet\('\/scopes'\)/.test(loadBlock) &&
    loadBlock.indexOf("apiGet('/http/status')") > loadBlock.indexOf('if (!withoutDsh)'),
  loadBlock.replace(/\s+/g, ' ').slice(0, 160),
)
check('scopes card: an empty list still renders the card', !/if \(list\.length === 0\) return null/.test(scopesCard), scopesCard.slice(0, 80))
check('scopes card: the empty state has a line of its own', /empty \? t\('scopes\.empty'\)/.test(scopesCard))
check('scopes card: the folded line counts conversations and rules', /fmt\(t\('scopes\.summary'\), \{ n: list\.length, rules \}\)/.test(scopesCard))
/* A limit is set by the agent, so the panel is the only place it can be read;
   hiding the table behind a click made the person who has to check it hunt for
   it. It therefore starts open. */
check('scopes card: the table starts expanded', /const \[scopesOpen, setScopesOpen\] = React\.useState\(true\)/.test(source))
check('scopes card: collapsing is still possible', /onClick: \(\) => setScopesOpen\(!scopesOpen\)/.test(scopesCard) && /t\('scopes\.hide'\)/.test(scopesCard))
check('scopes card: every row can be removed', /onClick: \(\) => void removeScope\(entry\.session\)/.test(scopesCard))
check('scopes card: the whole set can be cleared', /onClick: clearScopes/.test(scopesCard))
check(
  'scopes card: the conversation id is shown in full',
  /entry\.session \|\| '—'/.test(scopesCard) && !/shortSession/.test(source),
  scopesCard.slice(0, 120),
)
check('scopes card: a known title is shown above the id', /entry\.title\s*\n?\s*\? h\('span', \{ className: 'dbmcp-scope-title'/.test(scopesCard))
check('scopes card: archived conversations keep a parked section', /parked\.map\(\(entry\) => row\(entry, true\)\)/.test(scopesCard))
check('scopes card: parked rows explain why they are still listed', /t\('scopes\.parkedHint'\)/.test(scopesCard))

/* The list is a table, not a stack of chips: an id, a name and a set of data
   sources are three different kinds of thing, and columns read across far
   better than a run-on line. The header sticks so a long list cannot scroll it
   away, and each column declares its own width so a long id cannot squeeze the
   name out of view. */
check('scopes card: the rows are table rows', /h\(\s*'tr'/.test(scopesCard) && /h\(\s*'tbody'/.test(scopesCard))
check('scopes card: every column has a heading', /t\('scopes\.columnId'\)/.test(scopesCard) && /t\('scopes\.columnTitle'\)/.test(scopesCard) && /t\('scopes\.columnSources'\)/.test(scopesCard))
check('scopes card: a missing name still has a cell', /t\('scopes\.noTitle'\)/.test(scopesCard))
check('scopes card: the header sticks while the body scrolls', /\.dbmcp-scope-th \{[^}]*position: sticky/.test(source))
check('scopes card: the id column wraps instead of truncating', /\.dbmcp-scope-id \{[^}]*word-break: break-all/.test(source))
check('scopes card: the box scrolls on its own', /\.dbmcp-scope-box \{[^}]*overflow: auto/.test(source))

/* Page A — the relation graph. Two things matter and both are visible here:
   an edge reads as a join path rather than as metadata, and the buttons a row
   offers are decided by its status. A pending edge can be confirmed; a trusted
   one cannot be quietly changed. */
const graphCard = source.slice(source.indexOf('const edgeStatusClass ='), source.indexOf('let body'))
check('graph page: it is its own tab', /tab !== 'graph' \? null : renderGraph\(\)/.test(source))
check(
  'graph page: the tab opens the working half of the row',
  mod.__test.TABS.map((tab) => tab.id).indexOf('graph') === 7,
  mod.__test.TABS.map((tab) => tab.id).join(','),
)
/* Both ends are spelled through `spellColumn`, which adds the schema only when
   the edge carries one — so a single-schema source reads exactly as before and a
   multi-schema one tells `sales.customer` from `archive.customer`. */
check('graph page: an edge reads left to right', /spellColumn\(edge\.from\)/.test(graphCard) && /spellColumn\(edge\.to\)/.test(graphCard) && /function spellColumn\(endpoint\)/.test(source) && /function spellName\(schema, table\)/.test(source))
check('graph page: the arrow says the direction', /dbmcp-edge-arrow/.test(graphCard) && /' → '/.test(graphCard))
check('graph page: the status is a chip of its own', /edgeStatusClass\(status\)/.test(graphCard))
check('graph page: the second line carries the evidence', /edgeMeta\(edge\)/.test(graphCard))
check(
  'graph page: the evidence names the source and the counters',
  /graph\.sourceFk/.test(source) && /graph\.confirmedTimes/.test(source) && /graph\.fanout/.test(source),
)
check('graph page: four filters, each with a count', /graph\.filterAll/.test(graphCard) && /graph\.filterPending/.test(graphCard) && /graph\.filterConfirmed/.test(graphCard) && /graph\.filterBroken/.test(graphCard))
check(
  'graph page: a filter button shows its count',
  /\$\{filter\.label\} \$\{filter\.count\}/.test(graphCard),
)
/* Forty joins are read by looking for one. The search box narrows the rows and
   leaves the counts alone, because the counts are the graph's own totals. */
check(
  'graph page: the toolbar carries a search box',
  /t\('graph\.searchEdges'\)/.test(graphCard) &&
    /dbmcp-graph-search/.test(graphCard) &&
    /remember\('graphQuery', setGraphQuery\)/.test(graphCard),
)
check(
  'graph page: the search reads the join and the evidence around it',
  /spellColumn\(edge\.from\)/.test(graphCard) &&
    /spellColumn\(edge\.to\)/.test(graphCard) &&
    /edge\.condition/.test(graphCard) &&
    /edge\.places/.test(graphCard),
)
check(
  'graph page: a search that matches nothing says so',
  /t\('graph\.emptySearch'\)/.test(graphCard),
)
check(
  'graph page: two edges to a row, one when the panel is narrow',
  /grid-template-columns: repeat\(auto-fill, minmax\(340px, 1fr\)\)/.test(source),
)
check('graph page: a pending edge offers confirm and reject', /status === 'pending'/.test(graphCard) && /sendFeedback\(edge, 'ok'\)/.test(graphCard) && /setGraphReason\(edge\.id\)/.test(graphCard))
check('graph page: rejecting asks for the reason', /graph\.rejectHint/.test(source) && /pick\('wrong_column'\)/.test(graphCard) && /pick\('needs_condition'\)/.test(graphCard) && /pick\('not_unique'\)/.test(graphCard))
check('graph page: a condition can be attached from the row', /setGraphCondition\(edge\.id\)/.test(graphCard) && /saveCondition\(edge, graphConditionDraft\)/.test(graphCard))
check(
  'graph page: a stale edge says why it broke',
  /status === 'stale' \|\| status === 'rejected' \? edgeReason\(edge\)/.test(graphCard) && /graph\.failedBecause/.test(source),
)
check(
  'graph page: a stale edge can be repaired or dropped',
  /status === 'stale'/.test(graphCard) && /removeEdge\(edge\)/.test(graphCard),
)
check(
  'graph page: a confirmed or trusted edge offers no second confirmation',
  /status === 'confirmed' \|\| status === 'trusted'/.test(graphCard) &&
    !/status === 'confirmed' \|\| status === 'trusted'[\s\S]{0,600}?sendFeedback\(edge, 'ok'\)/.test(graphCard),
)
/* A verdict given by mistake used to be permanent: the row's only door was its
   record, and the record is read-only. The correction returns the edge to
   pending, which is where every other action already lives. */
check(
  'graph page: a confirmation can be taken back',
  /sendFeedback\(edge, 'withdrawn'\)/.test(graphCard) && /graph\.withdraw/.test(source),
)
check(
  'graph page: its confirmation record can be opened',
  /setGraphOpen\(open \? '' : edge\.id\)/.test(graphCard) && /edgeHistory\(edge\)/.test(graphCard),
)
check('graph page: a new join is added from a form', /renderEdgeForm\(\)/.test(graphCard) && /graph\.addHint/.test(source))
check('graph page: the foreign keys can be imported', /discoverEdges\(\)/.test(graphCard) && /graph\.discover/.test(graphCard))
check('graph page: the datasource is picked, not typed', /className: 'dbmcp-input dbmcp-select'/.test(graphCard))
check(
  'graph page: a datasource is required before anything is read',
  /sources\.length === 0/.test(graphCard) && /graph\.noSources/.test(source),
)
check('graph page: an empty graph explains what to do next', /graph\.empty/.test(graphCard) && /graph\.emptyFiltered/.test(graphCard))
check('graph page: the row border carries the status colour', /\.dbmcp-edge\.is-pending \{/.test(source) && /\.dbmcp-edge\.is-trusted \{/.test(source))

/* A join that arrived from a shared bundle still carries the places it was read
   from. The row shows every one of them, not just the first. */
check(
  'graph page: an edge names the file it was read from',
  /edgePlaces/.test(graphCard) &&
    /graph\.readFrom/.test(graphCard) &&
    /edge\.places/.test(graphCard) &&
    /\.dbmcp-edge-places/.test(source),
)

/* The second line answers "what does this join cost me" before the reader has to
   ask: whether the target column is indexed, how big the table is and how long a
   step took last time. An edge whose cost was never measured keeps the line
   readable instead of printing "undefined". */
check(
  'graph page: the evidence says whether the column is indexed',
  /edgeIndexLabel\(cost\)/.test(graphCard) && /indexed === true/.test(graphCard),
)
check(
  'graph page: an unmeasured edge still reads',
  /graph\.indexUnknown/.test(source) && /graph\.indexYes/.test(source) && /graph\.indexNo/.test(source),
)
check(
  'graph page: the evidence carries the row count and the step time',
  /graph\.rows/.test(graphCard) && /graph\.avgMs/.test(graphCard) && /cost\.avgMs/.test(graphCard),
)

/* The four thresholds that decide what a step may cost used to be module
   constants; they are now a card of their own on the graph page. The card has to
   be reachable from the graph tab, save one field at a time, and quote the same
   caps the server clamps to. */
const costCard = source.slice(source.indexOf('const COST_RULES ='), source.indexOf('const renderScopes ='))
check(
  'graph page: the cost thresholds have a card of their own',
  /tab !== 'graph' \? null : renderCost\(\)/.test(source) && /const renderCost = \(\)/.test(source) && /cost\.title/.test(source),
)
check(
  'graph page: the four thresholds are editable numbers',
  /key: 'slowMs'/.test(costCard) &&
    /key: 'timingWindow'/.test(costCard) &&
    /key: 'trustSamples'/.test(costCard) &&
    /key: 'bigTableRows'/.test(costCard),
)
check(
  'graph page: a threshold is saved on its own',
  /apiPost\('\/settings', \{ cost: next \}\)/.test(costCard) && /cost\.saved/.test(source),
)
check(
  'graph page: each threshold names itself and explains what it changes',
  /cost\.slowMsHint/.test(costCard) &&
    /cost\.timingWindowHint/.test(costCard) &&
    /cost\.trustSamplesHint/.test(costCard) &&
    /cost\.bigTableRowsHint/.test(costCard),
)
check(
  'graph page: the panel caps match the ones the server clamps to',
  /min: 10, max: 60000/.test(costCard) && /min: 1000, max: 1000000000/.test(costCard),
)

// Page B — the trace result. The page must take a value and nothing else that
// could look like a statement, and every step must be judgeable.
const traceCard = source.slice(source.indexOf('const traceStepDirection ='), source.indexOf('let body'))
const traceLogic = source.slice(source.indexOf('const traceTarget ='), source.indexOf('const [textPolicyDraft'))
check('trace page: it is its own tab', /tab !== 'trace' \? null : renderTrace\(\)/.test(source))
check(
  'trace page: the tab closes the working half, before share',
  mod.__test.TABS.map((tab) => tab.id).indexOf('trace') === 9,
  mod.__test.TABS.map((tab) => tab.id).join(','),
)
check(
  'trace page: it takes a value, never a statement',
  /apiPost\('\/trace', \{/.test(traceLogic) && /value,/.test(traceLogic) && !/\bsql\s*:/.test(traceLogic),
)
check(
  'trace page: the entry table and column are optional',
  /const entryTable = startAt && startAt\.table \? startAt\.table : traceTable\.trim\(\)/.test(traceLogic) &&
    /const entryColumn = startAt && startAt\.column \? startAt\.column : traceColumn\.trim\(\)/.test(traceLogic) &&
    /entry_table: entrySchema \? `\$\{entrySchema\}\.\$\{entryTable\}` : entryTable \|\| undefined/.test(traceLogic) &&
    /entry_column: entryColumn \|\| undefined/.test(traceLogic),
)
check(
  'trace page: the direction is one of three',
  /trace\.dirBoth/.test(source) && /trace\.dirDown/.test(source) && /trace\.dirUp/.test(source),
)
check('trace page: a blank value is refused before the walk', /trace\.needValue/.test(traceLogic))
check(
  'trace page: a step reads as its depth, its table and its rows',
  /dbmcp-trace-mark/.test(traceCard) && /node\.table/.test(traceCard) && /trace\.rows/.test(traceCard),
)
check(
  'trace page: a broken chain says so in the step',
  /status === 'empty'/.test(traceCard) && /trace\.chainBreaks/.test(source),
)
check('trace page: a capped step is marked', /node\.truncated/.test(traceCard) && /trace\.truncated/.test(source))
check(
  'trace page: each step shows the edge it travelled',
  /edge\.from\.table/.test(traceCard) &&
    /edge\.to\.column/.test(traceCard) &&
    /edgeStatusClass\(edge\.status\)/.test(traceCard),
)
check(
  'trace page: each step carries the four judgements',
  /judgeStep\(edge\.id, 'ok'\)/.test(traceCard) &&
    /judgeStep\(edge\.id, 'too_many', 'not_unique'\)/.test(traceCard) &&
    /judgeStep\(edge\.id, 'missing'\)/.test(traceCard) &&
    /judgeStep\(edge\.id, 'irrelevant'\)/.test(traceCard),
)
check(
  'trace page: judging a step feeds the edge behind it',
  /judgeStep\(edge\.id,/.test(traceCard) && /edge_id: edgeId/.test(source),
)
check(
  'trace page: pending edges are listed but not walked',
  /trace\.pendingTitle/.test(source) && /trace\.pendingHint/.test(source) && /pending\.map/.test(traceCard),
)
check(
  'trace page: the summary names the entry it picked',
  /trace\.summary/.test(source) && /entry\.table/.test(traceCard) && /entry\.column/.test(traceCard),
)
check(
  'trace page: warnings and stops stay visible',
  /trace\.warnings/.test(source) && /trace\.stopped/.test(source) && /warnings\.map/.test(traceCard) && /stopped\.map/.test(traceCard),
)
check('trace page: the value itself is never echoed back', !/traceValue\}/.test(traceCard))
check('trace page: a datasource is required before anything is walked', /trace\.noSources/.test(source))

/* A step that would scan a whole table is a question, not a result: it says why
   it did not run and offers the one button that lets it run, which re-sends the
   trace with confirm_slow. The panel itself can never set that flag any other
   way — no input fields, no state, only that click. */
check(
  'trace page: a full scan is stopped before it runs',
  /status === 'needs_confirm'/.test(traceCard) && /trace\.needsConfirm/.test(source),
)
check(
  'trace page: the stopped step offers the one way to allow it',
  /trace\.continueAnyway/.test(traceCard) && /runTrace\(node\.edge && node\.edge\.id \? \[node\.edge\.id\] : undefined\)/.test(traceCard),
)
/* A step that never ran is not "0 rows": needs_confirm means the walk refused a
   full scan, error means the step failed. Both must say so in the graph box and
   in the detail panel instead of the misleading "0 rows". */
check(
  'trace page: a step that did not run is not labelled as zero rows',
  /traceRowLabel/.test(traceCard) &&
    /status === 'needs_confirm' \? t\('trace\.pendingRows'\)/.test(traceCard) &&
    /status === 'error' \? t\('trace\.failedRows'\)/.test(traceCard) &&
    /trace\.pendingRows/.test(source) &&
    /trace\.failedRows/.test(source),
)
check(
  'trace page: only that button sends confirm_slow',
  /confirm_slow: approved\.length \? approved : confirmSlow === true \? true : undefined/.test(traceLogic) &&
    (traceLogic.match(/confirm_slow/g) || []).length === 1,
)
/* One decision for many expensive steps: the refused hops come back as
   `confirmTargets`, the reader ticks what they agree to, and there is no
   "run all" — each scan is chosen on purpose. */
check(
  'trace page: the refused steps are one list with one decision',
  /const confirmTargets = \(trace && Array\.isArray\(trace\.confirmTargets\)\) \? trace\.confirmTargets : \[\]/.test(traceCard) &&
    /trace\.confirmTitle/.test(traceCard) &&
    /trace\.confirmTick/.test(traceCard) &&
    /trace\.confirmRun/.test(traceCard) &&
    /trace\.confirmNone/.test(traceCard) &&
    /onClick: \(\) => void runTrace\(traceApproved\.slice\(\)\)/.test(traceCard),
)
check(
  'trace page: only the smallest table is ticked for the reader',
  /const sized = targets\.filter\(\(item\) => item && typeof item\.rowEstimate === 'number' && item\.edge\)/.test(traceLogic) &&
    /sized\.slice\(\)\.sort\(\(a, b\) => a\.rowEstimate - b\.rowEstimate\)\[0\]\.edge/.test(traceLogic) &&
    !/trace\.confirmAll/.test(source),
)
check(
  'trace page: each step reports how long it took',
  /trace\.stepMs/.test(traceCard) && /node\.ms/.test(traceCard),
)
check(
  'trace page: the summary counts the steps it refused',
  /summary\.needsConfirm/.test(traceCard) && /trace\.needsConfirmSome/.test(source),
)

/* One scope (the scene dropdown) and one reading. A scene that declares stages
   is read stage by stage unless the reader asks for the graph; everything else
   has only the graph. The old flat list is gone. */
check(
  'trace page: a scene with stages reads by stage, the graph is the fallback',
  /const canReadByStage = Boolean\(chosenScene && Array\.isArray\(chosenScene\.stages\) && chosenScene\.stages\.length > 0\)/.test(traceCard) &&
    /const readByStage = canReadByStage && traceRead !== 'graph'/.test(traceCard) &&
    /readByStage && trace && trace\.stages\s*\n?\s*\? renderStages\(trace\.stages\)/.test(traceCard) &&
    /!\(readByStage && trace && trace\.stages\) && steps\.length > 0\s*\n?\s*\? traceOverview\(\)/.test(traceCard) &&
    /renderStages\(trace\.stages\)/.test(traceCard) &&
    !/renderTraceFlat/.test(source) &&
    !/traceView/.test(source) &&
    !/trace\.viewGraph/.test(source) &&
    !/trace\.viewFlat/.test(source),
)
check(
  'trace page: the stage/graph switch only exists for a scene that has stages',
  /const readPick = canReadByStage\s*\n?\s*\? h\(/.test(traceCard) &&
    /remember\('traceRead', setTraceRead\)\('stage'\)/.test(traceCard) &&
    /remember\('traceRead', setTraceRead\)\('graph'\)/.test(traceCard) &&
    /trace\.readStage/.test(source) &&
    /trace\.readGraph/.test(source),
)
check(
  'trace page: the step picked in the graph is read under it, not in a second tree',
  /const traceDetailNode = \(node, sceneOn\) =>/.test(traceCard) &&
    /const traceAllNodes = \(nodes\) =>/.test(traceCard) &&
    /className: 'dbmcp-trace-detail', id: 'dbmcp-trace-detail'/.test(traceCard) &&
    /traceAllNodes\(nodes\)\.find\(\(node\) => node\.index === traceFocus\) \|\| nodes\[0\]/.test(traceCard) &&
    !/dbmcp-trace-kids/.test(traceCard),
)
check(
  'trace page: the entry node is marked as the start and can be changed',
  /trace\.root/.test(source) && /trace\.changeEntry/.test(source) && /traceDetailNode/.test(traceCard),
)
// `entry_candidates` explains each place the value turned up — "primary key",
// "a declared join points here". The engine computed it and the panel discarded
// it, which left "this value lives in 3 places" with no way to choose between
// them except by guessing.
check(
  'trace page: each entry candidate says why it is a candidate',
  /candidateReason\(t, item\.reason\)/.test(traceCard) &&
    /const candidateReason = \(t, reason\) =>/.test(source) &&
    /value === 'primary key'\) return t\('trace\.whyPrimaryKey'\)/.test(source) &&
    /value === 'an edge of the relation graph points here'\) return t\('trace\.whyEdge'\)/.test(source) &&
    /'trace\.whyEdge': 'a declared join points here'/.test(source) &&
    /'trace\.whyEdge': '有一条已确认的连接指向这里'/.test(source) &&
    /dbmcp-trace-candidate-why/.test(source),
)
check(
  'trace page: a table already read upstream is not drawn a second time',
  /dbmcp-trace-node is-/.test(traceCard) &&
    !/node\.repeated/.test(source) &&
    !/trace\.repeatedNote/.test(source) &&
    !/is-repeat/.test(source) &&
    !/dbmcp-trace-index/.test(source) &&
    !/dbmcp-trace-cell/.test(source),
)
check(
  'trace page: rows are open under the picked step, and fold on demand',
  /trace\.showRowsN/.test(source) &&
    /traceRows\(node\)/.test(traceCard) &&
    /is-bound/.test(traceCard) &&
    /const \[traceFolded, setTraceFoldedState\] = React\.useState\(\(\) => \{/.test(source) &&
    /const open = !traceFolded\.includes\(node\.index\)/.test(traceCard) &&
    !/traceExpanded/.test(source),
)
check(
  'trace page: a join carries its own confidence chip',
  /const traceEdgeChip = \(edge, sceneOn\)/.test(traceCard) &&
    /trace\.sceneClaim/.test(source) &&
    /edgeStatusClass\(edge\.status\)/.test(traceCard),
)
check(
  'trace page: the legend separates the join from the rows',
  /trace\.legend/.test(source) && /trace\.legendFeedback/.test(source),
)
check(
  'trace page: more than one place to start becomes a chip, not a guess',
  /trace\.appearsIn/.test(source) && /runTrace\(undefined, \{ table/.test(traceCard) && /candidates\.map/.test(traceCard),
)
check(
  'trace page: the scene is a filter the reader can pick',
  /trace\.sceneAll/.test(source) && /scenes\.map/.test(traceCard) && /scene: traceScene \|\| undefined/.test(traceLogic),
)
/* The pick is remembered in the browser and the scene can be deleted from
   anywhere, so a remembered id outlives the scene it names. Used unchecked it
   sent a dead id and the walk failed with `unknown scene`. Three things keep
   that from happening: every listing re-checks the pick, a delete on the Scenes
   page clears a pick that names it, and a refusal the listing cannot explain is
   turned into a sentence instead of the raw id. */
const sceneGone = source.slice(source.indexOf('const [sceneIds, setSceneIds]'), source.indexOf('const sceneTarget'))
check(
  'trace page: a listing decides whether the remembered scene still exists',
  /const \[sceneIds, setSceneIds\] = React\.useState\(null\)/.test(source) &&
    /sceneIds\.indexOf\(String\(traceScene\)\) !== -1/.test(sceneGone) &&
    /setTraceScene\(''\)/.test(sceneGone) &&
    /writePanel\(\{ traceScene: '' \}\)/.test(sceneGone) &&
    /* A listing that failed knows nothing about the scenes, so it must not read
       as "all of them are gone" — that would wipe a pick that is still good. */
    /setSceneIds\(payload && payload\.ok === false \? null : list\.map\(\(scene\) => String\(scene\.id\)\)\)/.test(
      traceLogic,
    ) &&
    /catch \{[\s\S]{0,60}setSceneIds\(null\)/.test(traceLogic) &&
    !/catch \{[\s\S]{0,80}setSceneIds\(\[\]\)/.test(traceLogic),
)
check(
  'trace page: deleting the scene a walk is scoped to clears the pick',
  /if \(String\(traceScene\) === String\(draft\.id\)\)/.test(source) && /trace\.sceneGone/.test(source),
)
check(
  'trace page: a scene is read one row per stage, in business order',
  /const renderStages = \(stages\) =>/.test(traceCard) &&
    /const renderStageRow = \(row, index\) =>/.test(traceCard) &&
    /rows\.map\(renderStageRow\)/.test(traceCard) &&
    /className: `dbmcp-stage-row\$\{row\.missed \? ' is-missed' : ''\}\$\{nested \? ' is-nested' : ''\}\$\{weak \? ' is-weak' : ''\}\$\{row\.incomplete \? ' is-incomplete' : ''\}\$\{pending \? ' is-pending' : ''\}`/.test(
      traceCard,
    ) &&
    /stage\.sceneName/.test(source) &&
    /stage\.notFound/.test(source),
)
check(
  'trace page: a weak match is shown after the stages, never inside them',
  /const weak = \(stages && stages\.weak\) \|\| \[\]/.test(traceCard) &&
    /dbmcp-stage-other dbmcp-stage-weak/.test(traceCard) &&
    /weak\.map\(\(row, index\) => renderStageRow\(row, rows\.length \+ other\.length \+ index\)\)/.test(traceCard) &&
    /stage\.weakTitle/.test(source),
)
check(
  'trace page: a refused query reads 待确认, never 0 rows or not-found',
  /const pending = Boolean\(row\.pendingConfirm\)/.test(traceCard) &&
    /row\.missed \|\| row\.incomplete \|\| pending \? ''/.test(traceCard) &&
    /pending \? h\('span', \{ className: 'dbmcp-stage-status' \}, t\('stage\.pendingConfirm'\)\)/.test(traceCard) &&
    /row\.missed \|\| row\.incomplete \|\| pending \|\| weak/.test(traceCard) &&
    /'stage\.pendingConfirm'/.test(source) &&
    /'stage\.pendingHint'/.test(source),
)
check(
  'trace page: the approval bar shows with no walk steps (alias-only scene)',
  /trace && steps\.length === 0 && confirmTargets\.length > 0/.test(traceCard) &&
    /confirmBlock/.test(traceCard),
)
check(
  'trace page: feedback sits only where a decision is needed, else behind "..."',
  /const stageNeedsFeedback = \(row\) =>/.test(traceCard) &&
    /flags\.pending \|\| flags\.abnormalFanout \|\| flags\.empty/.test(traceCard) &&
    /stageNeedsFeedback\(row\)\s*\n?\s*\?/.test(traceCard) &&
    /h\('summary', \{ className: 'dbmcp-stage-morebtn' \}, '⋯'\)/.test(traceCard),
)
check(
  'trace page: an opened stage reads SQL, binds, timing and negative verdicts',
  /\(row\.detail \|\| \{\}\)\.sql/.test(traceCard) &&
    /\(row\.detail \|\| \{\}\)\.values/.test(traceCard) &&
    /\(row\.detail \|\| \{\}\)\.ms/.test(traceCard) &&
    /judgeStep\(\(row\.detail\.edge \|\| \{\}\)\.id, 'too_many', 'not_unique'\)/.test(traceCard) &&
    /judgeStep\(\(row\.detail\.edge \|\| \{\}\)\.id, 'missing'\)/.test(traceCard) &&
    /judgeStep\(\(row\.detail\.edge \|\| \{\}\)\.id, 'irrelevant'\)/.test(traceCard),
)
const removeMemberFn = source.slice(
  source.indexOf('const removeSceneTable = (table) =>'),
  source.indexOf('const openInGraph ='),
)
check(
  'scene: removing a member clears stages and keys that name it',
  /const removeSceneTable = \(table\) =>/.test(source) &&
    /const stages = \(current\.stages \|\| \[\]\)\.filter/.test(removeMemberFn) &&
    /const aliases = \{\}/.test(removeMemberFn) &&
    /keptEntries/.test(removeMemberFn) &&
    /const weakMatch = \(current\.weakMatch \|\| \[\]\)\.filter/.test(removeMemberFn) &&
    /scene\.memberRemoved/.test(source),
)
check(
  'scene: removing a business key leaves weak links alone',
  /const removeAlias = \(key\) =>/.test(source) &&
    !/weakMatch:[\s\S]{0,120}filter\(\(item\) => foldName\(item\.fromStage\)/.test(source) &&
    /delete aliases\[key\]/.test(source),
)
check(
  'trace page: the scene dropdown is the only scope control',
  /const \[traceRead, setTraceRead\] = React\.useState\(\(\) => String\(savedPanel\.traceRead \|\| 'stage'\)\)/.test(source) &&
    !/traceMode/.test(source) &&
    !/trace\.modeFree/.test(source) &&
    !/trace\.modeScene/.test(source) &&
    /trace\.sceneAll/.test(traceCard) &&
    /scenes\.map/.test(traceCard) &&
    /trace\.scene/.test(source) &&
    /scene: traceScene \|\| undefined/.test(traceLogic),
)
check(
  'copy: verdicts and fanout never leak internal words',
  /const verdictText = \(verdict, reason\) =>/.test(source) &&
    /verdict === 'too_many'\s*\n?\s*\? tooManyText\(reason\)/.test(source) &&
    /fmt\(t\('notice\.verdict'\), \{ verdict: verdictText\(verdict, reason\) \}\)/.test(source) &&
    /'graph\.fanout': '\{value\} row\(s\) per value on average'/.test(source) &&
    /cost\.indexed === true \|\| cost\.indexed === false\) parts\.push\(edgeIndexLabel/.test(source) &&
    !/'graph\.fanout': '扇出/.test(source),
)
// All three reject reasons are filed under the one `too_many` verdict, so the
// verdict alone used to read "Flagged: too many rows" whatever the reader had
// actually decided — a complaint about the database instead of the decision.
check(
  'copy: a rejected step names the reason, with the row count as evidence',
  /const tooManyText = \(reason\) =>/.test(source) &&
    /reason === 'wrong_column'[\s\S]{0,80}t\('verdict\.tooManyWrongColumn'\)/.test(source) &&
    /reason === 'needs_condition'[\s\S]{0,80}t\('verdict\.tooManyNeedsCondition'\)/.test(source) &&
    /reason === 'not_unique'[\s\S]{0,80}t\('verdict\.tooManyNotUnique'\)/.test(source) &&
    /'verdict\.tooManyWrongColumn': 'Flagged: wrong column \(matched too many rows\)'/.test(source) &&
    /'verdict\.tooManyWrongColumn': '已标记：连错列（命中过多）'/.test(source) &&
    /'verdict\.tooMany': 'Flagged: too many rows'/.test(source),
)
// A saved edge remembers why it stopped being trusted; the same reason the
// toast now names has to appear on the row too, or the two disagree.
check(
  'graph: an edge stopped by a rejection leads with the reason, not the symptom',
  /fmt\(t\('graph\.verdictTooManyReason'\), \{ reason \}\)/.test(source) &&
    /'graph\.verdictTooManyReason': '\{reason\} \(matched too many rows\)'/.test(source) &&
    /'graph\.verdictTooManyReason': '\{reason\}（命中过多）'/.test(source),
)
check(
  'trace page: a table outside the scene says so and can be folded in',
  /trace\.outsideTitle/.test(source) &&
    /trace\.outsideNote/.test(source) &&
    /trace\.addToScene/.test(source) &&
    /const name = spellName\(item\.schema, item\.table\)/.test(traceCard) &&
    /traceAddToScene\(name\)/.test(traceCard) &&
    /apiPost\('\/scenes\/save'/.test(traceCard),
)
check(
  'trace page: a node carries the values it was bound to, not a placeholder',
  /const traceValues = \(step\)/.test(traceCard) && /\(step\.condition \|\| \{\}\)\.binds/.test(traceCard),
)
check(
  'trace page: the shape is drawn once, left to right',
  /const traceOverview = \(\) =>/.test(traceCard) &&
    /className: 'dbmcp-trace-overview'/.test(traceCard) &&
    /'svg',/.test(traceCard) &&
    /const LANE_W = 340/.test(traceCard) &&
    /const GUTTER = 150/.test(traceCard),
)
check(
  'trace page: one column per depth, one box per table the walk reached',
  /const traceLanes = \(nodes\) =>/.test(traceCard) &&
    /lanes\[depth\]\.push\(node\)/.test(traceCard) &&
    /const BOX_W = 150/.test(traceCard) &&
    /dbmcp-ov-node is-/.test(traceCard),
)
check(
  'trace page: every taken join is a line in the graph, named by its columns',
  /const parent = node\.parent \? spots\[node\.parent\] : null/.test(traceCard) &&
    /className: `dbmcp-ov-link is-/.test(traceCard) &&
    /dbmcp-ov-edge-label/.test(traceCard) &&
    /edge\.from\.column/.test(traceCard),
)
check(
  'trace page: joins leave the parent on separate rows, not one smeared point',
  /const fanout = \{\}/.test(traceCard) &&
    /taken\[node\.parent\] = order \+ 1/.test(traceCard) &&
    /* The exits divide the box height, so the tenth child is as distinct as the
       second; a fixed step collapsed everything past the third onto one point. */
    /const inner = BOX_H - 8/.test(traceCard) &&
    /const offset = count > 1 \? 4 \+ \(inner \/ \(count - 1\)\) \* order : BOX_H \/ 2/.test(traceCard),
)
/* The lanes must be ordered so no two joins cross. Every step has one parent in
   the lane to its left, so ordering each lane by its parent's row is enough — and
   that is a property worth running, not just reading. */
const layoutSrc = source.slice(
  source.indexOf('const traceOrder = (lanes) =>'),
  source.indexOf('/* How far the picture may be magnified'),
)
const traceOrder = new Function(`${layoutSrc}\nreturn traceOrder`)()
const width = (lane) => lane.map((node) => node.index)
const crossings = (lanes) => {
  let count = 0
  const rows = {}
  lanes.forEach((lane) => lane.forEach((node, row) => { rows[node.index] = row }))
  for (let depth = 1; depth < lanes.length; depth += 1) {
    const pairs = lanes[depth].filter((node) => rows[node.parent] !== undefined)
    for (let a = 0; a < pairs.length; a += 1) {
      for (let b = a + 1; b < pairs.length; b += 1) {
        if (rows[pairs[a].parent] > rows[pairs[b].parent]) count += 1
      }
    }
  }
  return count
}
check(
  'trace page: joins are ordered so none of them cross, not by arrival order',
  /const traceOrder = \(lanes\) =>/.test(traceCard) &&
    !/const crossings = \(state\) =>/.test(traceCard) &&
    !/barycenter|barycentre/i.test(traceCard) &&
    /traceOrder\(traceLanes\(nodes\)\)/.test(traceCard),
)
{
  // Arrival order is breadth first, so two branch's children interleave:
  // lane 2 arrives 4,6,5,7 where 4/5 hang off 2 and 6/7 off 3 — one crossing.
  const lanes = [
    [{ index: 1, parent: null }],
    [{ index: 2, parent: 1 }, { index: 3, parent: 1 }],
    [
      { index: 4, parent: 2 },
      { index: 6, parent: 3 },
      { index: 5, parent: 2 },
      { index: 7, parent: 3 },
    ],
  ]
  const ordered = traceOrder(lanes)
  check(
    'trace page: the ordering really leaves zero crossings',
    crossings(ordered) === 0,
    `expected 0, got ${crossings(ordered)} in ${width(ordered[1])} / ${width(ordered[2])}`,
  )
  check(
    'trace page: siblings keep the order the walk reached them in',
    width(ordered[1]).join(',') === '2,3' && width(ordered[2]).join(',') === '4,5,6,7',
    `${width(ordered[1]).join(',')} / ${width(ordered[2]).join(',')}`,
  )
  check(
    'trace page: ordering a lane does not mutate the one it was given',
    width(lanes[1]).join(',') === '2,3' && width(lanes[2]).join(',') === '4,6,5,7',
    `${width(lanes[1]).join(',')} / ${width(lanes[2]).join(',')}`,
  )
}
check(
  'trace page: the graph can be zoomed instead of shrunk to fit',
  /const \[traceZoom, setTraceZoomState\] = React\.useState\(\(\) => \{/.test(source) &&
    /const ZOOM_MIN = 0\.4/.test(traceCard) &&
    /const ZOOM_MAX = 2\.5/.test(traceCard) &&
    /className: 'dbmcp-trace-zoom'/.test(traceCard) &&
    /setTraceZoom\(1\)/.test(traceCard),
)
check(
  'trace page: zooming resizes the picture, it does not re-lay it out',
  /viewBox: `0 0 \$\{width\} \$\{height\}`/.test(traceCard) &&
    /width: `\$\{Math\.round\(width \* traceZoom\)\}px`/.test(traceCard) &&
    /className: 'dbmcp-trace-scroll'/.test(traceCard) &&
    /Math\.round\(\(traceZoom \+ ZOOM_STEP\) \* 100\) \/ 100/.test(traceCard) &&
    /Math\.round\(\(traceZoom - ZOOM_STEP\) \* 100\) \/ 100/.test(traceCard),
)
check(
  'trace page: the join label sits in its own gutter, clear of every curve',
  /const elbow = x2 - GUTTER/.test(traceCard) &&
    /L \$\{x2\} \$\{y2\}/.test(traceCard) &&
    /x: x2 - GUTTER \+ 8/.test(traceCard) &&
    /textAnchor: 'start'/.test(traceCard),
)
check(
  'trace page: clicking a box reads that step underneath',
  /const focusTraceNode = \(index\) =>/.test(traceCard) &&
    /onClick: \(\) => focusTraceNode\(node\.index\)/.test(traceCard) &&
    /getElementById\('dbmcp-trace-detail'\)/.test(traceCard) &&
    /node\.index === current/.test(traceCard),
)

/* Page D — the one page that runs a statement the reader wrote. It is a single
   page on a single route, which is what keeps the panel from becoming a SQL
   console a page at a time. `SqlPanel` is presentational: everything it draws is
   a prop and it holds no state, so the checks below can render it with two props
   and put it into exactly the state they want to judge. */
const { SqlPanel } = mod.__test
if (typeof SqlPanel !== 'function') {
  check('sql page: exported for testing', false, 'SqlPanel missing')
} else {
  const shards = [
    { id: 'shard-a', name: 'A', group: 'gauss' },
    { id: 'shard-b', name: 'B', group: 'gauss' },
  ]
  /* The dictionary stub turns `{reason}` into nothing, so a template is asserted
     through a stub that spells its slots out — the same trick the failure-text
     checks above use. */
  const slotT = (key) => ({ 'code.detail': '{text} — {detail}' })[key] || key
  /* A paint of the page that costs the file no more than one failed check.
     `render()` already does this; `sqlPaint` is the same guard with the tree
     still reachable, for the checks that ask the panel a question rather than
     assert on one drawing. A throw inside a bare `SqlPanel(...)` takes the rest
     of the file — every check below it — down with it, and the run reports one
     crash instead of the failure that caused it. */
  const sqlPaint = (name, props) => render(`sql page ${name}`, () => SqlPanel(props))
  const paintTexts = (name, props) => {
    const tree = sqlPaint(name, props)
    return tree ? texts(tree) : []
  }
  const plain = render('sql page', () => SqlPanel({ t, sources: shards }))
  if (plain) {
    const lines = texts(plain)
    check('sql page: every source is offered', lines.includes('shard-a') && lines.includes('shard-b'), lines.join('|'))
    check('sql page: run button', lines.includes('sql.run'))
    const boxes = collect(plain, (node) => node.type === 'textarea')
    check('sql page: the statement is a textarea, not a one-line box', boxes.length === 1, `got ${boxes.length}`)
    check(
      'sql page: the statement box is the SQL box',
      /dbmcp-sql-text/.test(String((boxes[0] || { props: {} }).props.className)),
      String((boxes[0] || { props: {} }).props.className),
    )
    /* The one control that runs a statement used to be the same size and weight
       as the two fold switches beside it, so the row read as three peer buttons
       and only one of them did anything. It is the page's primary action, so it
       is drawn as one: bigger than the switches, and it says how to run without
       clicking. */
    const runButton = collect(plain, (node) => node.type === 'button' && texts(node).includes('sql.run'))[0]
    check(
      'sql page: the run button is the primary action, not a small one',
      runButton && /dbmcp-btn/.test(String(runButton.props.className)) &&
        /is-primary/.test(String(runButton.props.className)) &&
        !/is-small/.test(String(runButton.props.className)),
      String((runButton || { props: {} }).props.className),
    )
    check(
      'sql page: the run button carries its own class',
      runButton && /dbmcp-sql-run/.test(String(runButton.props.className)),
      String((runButton || { props: {} }).props.className),
    )
    check(
      'sql page: the run button says how to run without it',
      collect(runButton, (node) => node.type === 'kbd').length === 1 &&
        texts(runButton).includes('sql.runKey'),
      texts(runButton).join('|'),
    )
    /* Ctrl+Enter in the box runs, so a reader who is typing never has to leave
       the keyboard. The box owns no other key yet; Task 5 adds the completion
       keys, and this check must keep passing after it does. */
    check(
      'sql page: Ctrl+Enter in the statement box runs the statement',
      /\(event\) =>/.test(String((boxes[0] || { props: {} }).props.onKeyDown)) &&
        /event\.ctrlKey \|\| event\.metaKey/.test(String((boxes[0] || { props: {} }).props.onKeyDown)) &&
        /onRun\(\)/.test(String((boxes[0] || { props: {} }).props.onKeyDown)),
    )
    /* Two sources, two row boxes: the picker is the sources themselves, not a
       second naming scheme. The group heading has its own select-all box. */
    const plainSourceBoxes = collect(
      plain,
      (node) =>
        node.type === 'input' &&
        node.props.type === 'checkbox' &&
        String(node.props.className || '') !== 'dbmcp-group-pick',
    )
    check(
      'sql page: one box per source',
      plainSourceBoxes.length === 2,
      String(plainSourceBoxes.length),
    )
    /* Nothing is ticked on a first paint. A page whose first click runs a
       statement on every registered source is the accident the
       datasources-must-be-named rule exists to prevent. */
    check('sql page: nothing is ticked to start', !lines.includes('sql.confirmNoTx'), lines.join('|'))
    /* The group is the reader's own name for a set of sources, and it is how
       two shards of one database are told apart in a list of twenty. It is a
       user-typed name, so it is drawn as typed — there is no key for it. */
    check('sql page: a source shows the group it belongs to', lines.includes('gauss'), lines.join('|'))
    /* The picker draws the same group headings as the Data sources page: one
       per group, a declared name as typed and the unnamed bucket translated.
       The rows themselves no longer repeat the group as a trailing hint. */
    const mixed = sqlPaint('mixed groups', {
      t,
      sources: [{ id: 'shard-a', name: 'A', group: 'gauss' }, { id: 'shard-b', name: 'B' }],
    })
    const headings = mixed
      ? collect(mixed, (node) => String(node.props.className || '') === 'dbmcp-group-name').map((node) =>
          texts(node).join(''),
        )
      : []
    check(
      'sql page: the picker has one heading per group, including ungrouped',
      headings.join('|') === 'gauss|group.unassigned',
      headings.join('|'),
    )
    const rowHints = mixed
      ? collect(mixed, (node) => String(node.props.className || '') === 'dbmcp-item-pick')
          .map((node) => texts(node).join('|'))
          .filter((line) => line.includes('dbmcp-hint'))
      : ['missing']
    check(
      'sql page: the picker rows do not repeat their group',
      rowHints.length === 0,
      rowHints.join(' / '),
    )
    const emptyLines = paintTexts('empty registry', { t, sources: [] })
    check(
      'sql page: an empty registry explains what to do first',
      emptyLines.includes('sql.empty'),
      emptyLines.join('|'),
    )

    /* The picker draws the Data sources card itself. A bare render still shows
       the shared parts that identify a source, but leaves out the controls and
       status that only the Data sources page owns. */
    const richShard = {
      id: 'gauss-sample',
      name: 'gauss-sample',
      kind: 'gauss',
      target: '127.0.0.1:15432/postgres',
      group: 'gauss',
      readOnly: false,
      allowDdl: true,
      lastProbe: { ok: true, message: 'UNIQUE_PROBE_MARKER' },
    }
    const richTree = sqlPaint('picker shared card', { t, sources: [richShard] })
    const richText = richTree ? texts(richTree).join('|') : ''
    const richBadge = richTree
      ? collect(richTree, (node) => String(node.props.className || '') === 'dbmcp-kind-badge')
      : []
    const richTarget = richTree
      ? collect(richTree, (node) => String(node.props.className || '') === 'dbmcp-item-target')
      : []
    const richId = richTree
      ? collect(richTree, (node) => String(node.props.className || '').split(/\s+/).includes('dbmcp-idchip'))
      : []
    check(
      'sql page: bare picker rows draw the shared source identity',
      richBadge.length === 1 &&
        richTarget.length === 1 &&
        texts(richTarget[0]).join('') === richShard.target &&
        richId.length === 1 &&
        richText.includes('gauss-sample'),
      richText,
    )
    const richSwitches = richTree
      ? collect(richTree, (node) => node.props.role === 'switch' || /dbmcp-switch/.test(String(node.props.className || '')))
      : []
    const richProbes = richTree
      ? collect(richTree, (node) => /dbmcp-probe/.test(String(node.props.className || '')))
      : []
    check(
      'sql page: picker rows leave out the write/DDL switches and probe status',
      Boolean(richTree) &&
        richSwitches.length === 0 &&
        richProbes.length === 0 &&
        !richText.includes('UNIQUE_PROBE_MARKER') &&
        !richText.includes('sources.readwrite') &&
        !richText.includes('sources.ddl'),
      richText,
    )
    const richActions = richTree
      ? collect(richTree, (node) => String(node.props.className || '') === 'dbmcp-item-actions')
      : []
    check(
      'sql page: picker rows leave out the trailing action buttons',
      Boolean(richTree) &&
        richActions.length === 0 &&
        !richText.includes('action.test') &&
        !richText.includes('action.schema') &&
        !richText.includes('action.edit') &&
        !richText.includes('action.delete'),
      richText,
    )
    const rowBox = (tree) => {
      const label = tree ? collect(tree, (node) => String(node.props.className || '') === 'dbmcp-item-pick')[0] : null
      return label ? collect(label, (node) => node.type === 'input' && node.props.type === 'checkbox')[0] || null : null
    }
    const tickOutcomes = []
    const untickTree = sqlPaint('picker row untick', {
      t,
      sources: [richShard],
      ticked: ['other', 'gauss-sample'],
      onTicked: (ids) => tickOutcomes.push(ids),
    })
    const untickBox = rowBox(untickTree)
    if (untickBox && typeof untickBox.props.onChange === 'function') untickBox.props.onChange({})
    const tickTree = sqlPaint('picker row tick', {
      t,
      sources: [richShard],
      ticked: ['other'],
      onTicked: (ids) => tickOutcomes.push(ids),
    })
    const tickBox = rowBox(tickTree)
    if (tickBox && typeof tickBox.props.onChange === 'function') tickBox.props.onChange({})
    check(
      'sql page: one row checkbox changes only its own tick',
      tickOutcomes.length === 2 &&
        JSON.stringify(tickOutcomes[0]) === '["other"]' &&
        JSON.stringify(tickOutcomes[1]) === '["other","gauss-sample"]',
      JSON.stringify(tickOutcomes),
    )
    const busyBox = rowBox(sqlPaint('picker row busy', { t, sources: [richShard], ticked: ['gauss-sample'], busy: true }))
    check('sql page: a row checkbox is disabled while a run is in flight', Boolean(busyBox) && busyBox.props.disabled === true)
    /* The page owns the binding between its ticks and that renderer: the
       picker must be handed the shared Data sources row renderer, not a second
       card implementation. */
    const bindStart = appSource.indexOf('renderSourceRow: (source) =>')
    const bindEnd = bindStart === -1 ? -1 : appSource.indexOf('renderSql }', bindStart)
    const bindSource = bindStart === -1 ? '' : appSource.slice(bindStart, bindEnd === -1 ? bindStart + 700 : bindEnd)
    check(
      'sql page: the page binds the picker to the Data sources renderer',
      /renderItem\(source,\s*\{\s*ticked:\s*sqlTicked/.test(bindSource) &&
        /busy:\s*sqlBusy/.test(bindSource) &&
        /onToggle:/.test(bindSource),
      bindSource,
    )
    const itemStart = appSource.indexOf('const renderItem =')
    const itemEnd = itemStart === -1 ? -1 : appSource.indexOf('const renderGroupCreate =', itemStart)
    const itemSource = itemStart === -1 || itemEnd === -1 ? '' : appSource.slice(itemStart, itemEnd)
    check(
      'sql page: the shared renderer drops its trailing actions in the picker',
      /actions:\s*choosing\s*\?\s*null\s*:\s*actions/.test(itemSource),
    )
  }
  check(
    'sql page: the run button is drawn bigger than the fold switches',
    /\.dbmcp-btn\.dbmcp-sql-run \{/.test(styleSource) &&
      /\.dbmcp-btn\.dbmcp-sql-run \{[^}]*font-size: 14px/.test(styleSource) &&
      /\.dbmcp-btn\.dbmcp-sql-run \{[^}]*padding: 9px 18px/.test(styleSource),
  )
  /* Run is disabled until at least one source is ticked and stays disabled
     while a statement is in flight. Checked by behaviour, because the class
     check above says nothing about the disabled attribute. */
  {
    const runButtonOf = (props) => {
      const tree = sqlPaint('run disabled', { t, sources: shards, ...props })
      return tree ? collect(tree, (node) => node.type === 'button' && /dbmcp-sql-run/.test(String(node.props.className || '')))[0] : null
    }
    const none = runButtonOf({ ticked: [] })
    const one = runButtonOf({ ticked: ['shard-a'] })
    const busy = runButtonOf({ ticked: ['shard-a'], busy: true })
    check(
      'sql page: run is disabled with no ticked source',
      Boolean(none) && none.props.disabled === true,
      JSON.stringify(none && none.props.disabled),
    )
    check(
      'sql page: run is enabled with a ticked source',
      Boolean(one) && one.props.disabled === false,
      JSON.stringify(one && one.props.disabled),
    )
    check(
      'sql page: run is disabled while a statement is in flight',
      Boolean(busy) && busy.props.disabled === true,
      JSON.stringify(busy && busy.props.disabled),
    )
  }
  /* `.dbmcp-btn.is-primary` is two classes and sets `font-weight: 500`; a
     single-class `.dbmcp-sql-run` at 0,1,0 loses to it whatever the file order,
     so the weight would silently never land. The selector has to carry both
     classes to win the cascade. */
  check(
    'sql page: the run button keeps its weight over the primary button',
    /\.dbmcp-btn\.dbmcp-sql-run \{[^}]*font-weight: 600/.test(styleSource) &&
      !/(^|\s)\.dbmcp-sql-run\s*\{/.test(styleSource),
  )
  /* Ctrl+Enter by behaviour, not by source text: render the panel with an onRun
     spy, take the textarea's handler and call it. A handler that fired on bare
     Enter, or forgot preventDefault, would slip past the regex checks above and
     not past this one. */
  {
    let runs = 0
    let prevents = 0
    const spyTree = sqlPaint('run key', { t, sources: shards, ticked: ['shard-a'], onRun: () => { runs += 1 } })
    const keyBox = spyTree ? collect(spyTree, (node) => node.type === 'textarea')[0] : null
    const press = keyBox && typeof keyBox.props.onKeyDown === 'function' ? keyBox.props.onKeyDown : null
    const eventFor = (extra) => ({ key: 'Enter', preventDefault: () => { prevents += 1 }, ...extra })
    if (press) press(eventFor({ ctrlKey: true }))
    const afterChord = `${runs}/${prevents}`
    if (press) press(eventFor({}))
    check(
      'sql page: Ctrl+Enter runs the statement and bare Enter does not',
      afterChord === '1/1' && runs === 1 && prevents === 1,
      `after chord ${afterChord}, after bare ${runs}/${prevents}`,
    )
  }

  /* The picker has a search of its own, and it changes what the two tick
     buttons mean: they act on the rows on screen. A "Tick all" that quietly
     ticked a source the reader had filtered away would be a way to run the
     statement somewhere nobody looked. `onTicked` is a spy here, so the check
     reads the list the button would actually hand over, not merely that a
     handler is wired. */
  const buttonSaying = (tree, text) =>
    collect(tree, (node) => node.type === 'button' && (node.children || []).some((child) => child === text))[0]
  const pickShards = [
    { id: 'shard-a', name: 'A', group: 'gauss' },
    { id: 'shard-b', name: 'B', group: 'gauss' },
    { id: 'rec-one', name: 'R', group: 'oracle' },
  ]
  const pickTree = (extra) => sqlPaint('picker', { t, sources: pickShards, ...extra })
  const plainPick = pickTree({})
  if (plainPick) {
    const box = collect(plainPick, (node) => /dbmcp-sql-pick-find/.test(String(node.props.className || '')))[0]
    check(
      'sql page: the source picker has a search box of its own',
      Boolean(box) && box.props.type === 'search' && box.props['aria-label'] === 'sql.sourceFilter' && box.props.placeholder === 'sql.sourceFilterHint',
      JSON.stringify(box ? box.props : null),
    )
    check(
      'sql page: every source is listed until the box is used',
      collect(plainPick, (node) => /dbmcp-item-pick/.test(String(node.props.className || ''))).length === 3,
      String(collect(plainPick, (node) => /dbmcp-item-pick/.test(String(node.props.className || ''))).length),
    )
  }
  const narrowed = pickTree({ sourceQuery: 'oracle' })
  check(
    'sql page: the source search narrows the list',
    Boolean(narrowed) &&
      collect(narrowed, (node) => /dbmcp-item-pick/.test(String(node.props.className || ''))).length === 1 &&
      texts(narrowed).includes('rec-one'),
    narrowed ? texts(narrowed).join('|') : 'no tree',
  )
  /* A picker row is the Data sources card, so it shows the connection target
     too and the search may read it. The probe status is the one part the card
     drops here, so a needle that only its message contains stays hidden. */
  const quietShard = { id: 'gauss-sample', name: 'gauss-sample', kind: 'gauss', target: '127.0.0.1:15432/postgres', group: 'probe' }
  const shownByTarget = sqlPaint('picker fields', { t, sources: [quietShard], sourceQuery: 're' })
  check(
    'sql page: the source search reads the target the card shows',
    Boolean(shownByTarget) && collect(shownByTarget, (node) => /dbmcp-item-pick/.test(String(node.props.className || ''))).length === 1,
    shownByTarget ? texts(shownByTarget).join('|') : 'no tree',
  )
  const probedShard = { ...quietShard, lastProbe: { ok: true, message: 'UNIQUE_PROBE_MARKER' } }
  const hiddenByProbe = sqlPaint('picker probe', { t, sources: [probedShard], sourceQuery: 'UNIQUE_PROBE_MARKER' })
  check(
    'sql page: the source search ignores the probe status the card drops',
    Boolean(hiddenByProbe) && collect(hiddenByProbe, (node) => /dbmcp-item-pick/.test(String(node.props.className || ''))).length === 0,
    hiddenByProbe ? texts(hiddenByProbe).join('|') : 'no tree',
  )
  const shownByGroup = sqlPaint('picker group', { t, sources: [quietShard], sourceQuery: 'probe' })
  check(
    'sql page: the group on the row is enough to find it',
    Boolean(shownByGroup) && collect(shownByGroup, (node) => /dbmcp-item-pick/.test(String(node.props.className || ''))).length === 1,
    shownByGroup ? texts(shownByGroup).join('|') : 'no tree',
  )
  check(
    'sql page: a source search that matches nothing says so',
    paintTexts('picker empty', { t, sources: pickShards, sourceQuery: 'zzz' }).includes('sql.sourceFilterEmpty'),
  )
  /* Tick all, filtered: the answer must be the shown ids only, and the ticks
     already held must survive — a filter is a way to find sources, not a way to
     lose the ones found before it. */
  const tickAllNarrow = (() => {
    const seen = []
    const tree = pickTree({ sourceQuery: 'oracle', ticked: ['shard-a'], onTicked: (ids) => seen.push(ids) })
    const button = tree ? buttonSaying(tree, 'sql.pickAll') : null
    if (button && typeof button.props.onClick === 'function') button.props.onClick()
    return seen
  })()
  check(
    'sql page: tick all ticks the sources the search is showing, and keeps the rest',
    tickAllNarrow.length === 1 && JSON.stringify(tickAllNarrow[0]) === '["shard-a","rec-one"]',
    JSON.stringify(tickAllNarrow),
  )
  /* Untick, filtered: it removes the shown ticks and leaves the hidden ones, so
     narrowing the list is never a way to silently drop a tick off screen. */
  const tickNoneNarrow = (() => {
    const seen = []
    const tree = pickTree({ sourceQuery: 'gauss', ticked: ['rec-one', 'shard-a'], onTicked: (ids) => seen.push(ids) })
    const button = tree ? buttonSaying(tree, 'sql.pickNone') : null
    if (button && typeof button.props.onClick === 'function') button.props.onClick()
    return seen
  })()
  const untickOffered = buttonSaying(pickTree({ sourceQuery: 'oracle', ticked: ['rec-one'] }), 'sql.pickNone')
  const untickHidden = buttonSaying(pickTree({ sourceQuery: 'oracle', ticked: ['shard-a'] }), 'sql.pickNone')
  check(
    'sql page: untick all is offered only when a shown source is ticked',
    Boolean(untickOffered) && !untickHidden,
    `${untickOffered ? 'offered' : 'absent'} / ${untickHidden ? 'offered' : 'absent'}`,
  )
  check(
    'sql page: untick all clears only the shown sources',
    tickNoneNarrow.length === 1 && JSON.stringify(tickNoneNarrow[0]) === '["rec-one"]',
    JSON.stringify(tickNoneNarrow),
  )
  /* Both buttons say what they will do next: Tick all is spent once every shown
     source is ticked, and there is nothing to untick when none of them is. */
  const allShownTicked = buttonSaying(pickTree({ ticked: pickShards.map((source) => source.id) }), 'sql.pickAll')
  const oneShownLeft = buttonSaying(pickTree({ ticked: ['shard-a'] }), 'sql.pickAll')
  check(
    'sql page: tick all is spent only when every shown source is already ticked',
    Boolean(allShownTicked) && allShownTicked.props.disabled === true && Boolean(oneShownLeft) && oneShownLeft.props.disabled === false,
    `${allShownTicked ? allShownTicked.props.disabled : 'missing'} / ${oneShownLeft ? oneShownLeft.props.disabled : 'missing'}`,
  )
  const emptyShown = pickTree({ sourceQuery: 'zzz' })
  const emptyTickAll = emptyShown ? buttonSaying(emptyShown, 'sql.pickAll') : null
  check(
    'sql page: a search that matches nothing leaves nothing to tick',
    Boolean(emptyTickAll) && emptyTickAll.props.disabled === true,
    emptyTickAll ? String(emptyTickAll.props.disabled) : 'missing',
  )

  /* The consent box follows the tick count, never the statement: it is there
     with two sources ticked and gone with one, whatever is typed. A control that
     appeared and disappeared while typing would be worse than one that is
     simply always there. */
  const twoTicked = sqlPaint('two ticked', {
    t,
    sources: shards,
    ticked: ['shard-a', 'shard-b'],
    statement: 'select 1',
  })
  const oneTicked = sqlPaint('one ticked', { t, sources: shards, ticked: ['shard-a'], statement: 'select 1' })
  const twoLines = twoTicked ? texts(twoTicked) : []
  const oneLines = oneTicked ? texts(oneTicked) : []
  check('sql page: two sources ask for consent', twoLines.includes('sql.confirmNoTx'), twoLines.join('|'))
  check('sql page: one source does not', !oneLines.includes('sql.confirmNoTx'), oneLines.join('|'))
  check(
    'sql page: the consent line explains itself',
    twoLines.includes('sql.confirmNoTxHint'),
    twoLines.join('|'),
  )
  check(
    'sql page: the consent box is a third checkbox, not a word',
    collect(
      twoTicked,
      (node) =>
        node.type === 'input' &&
        node.props.type === 'checkbox' &&
        String(node.props.className || '') !== 'dbmcp-group-pick',
    ).length === 3,
    String(
      collect(
        twoTicked,
        (node) =>
          node.type === 'input' &&
          node.props.type === 'checkbox' &&
          String(node.props.className || '') !== 'dbmcp-group-pick',
      ).length,
    ),
  )
  check(
    'sql page: the typed statement comes back',
    String((collect(twoTicked, (node) => node.type === 'textarea')[0] || { props: {} }).props.value) === 'select 1',
  )
  const busyTree = sqlPaint('busy', { t, sources: shards, busy: true })
  check(
    'sql page: a busy page says what it is doing and refuses a second run',
    texts(busyTree).includes('sql.running') &&
      collect(busyTree, (node) => node.type === 'button' && node.props.disabled === true).length > 0,
  )
  /* The key hint is a promise the box is disabled and so cannot keep. While a
     run is in flight the button says it is running and stops advertising the
     shortcut. */
  {
    const busyKeys = busyTree ? collect(busyTree, (node) => node.type === 'kbd').length : -1
    check(
      'sql page: the key hint goes away while a run is in flight',
      busyKeys === 0,
      String(busyKeys),
    )
  }
  check(
    'sql page: a run with nothing ticked is refused before it is sent',
    paintTexts('no source', { t, sources: shards, error: t('sql.noSource') }).includes('sql.noSource'),
  )

  /* The two outcomes a reader actually meets: one source answered and one did
     not, and a statement that changes data — which has no rows to stack. */
  const fanOut = {
    ok: true,
    sql: 'select id from customer',
    changed: false,
    partial: false,
    sources: [
      {
        datasource: { id: 'shard-a', name: 'A', kind: 'gauss', readOnly: true, target: 'h1:5432/shop' },
        ok: true,
        columns: ['id'],
        rows: [[1], [2]],
        rowCount: 2,
        truncated: false,
        elapsedMs: 4,
      },
      {
        datasource: { id: 'shard-b', name: 'B', kind: 'gauss', readOnly: true, target: 'h2:5432/shop' },
        ok: false,
        error: { code: 'db_error', message: 'connection refused', hint: 'raise the timeout' },
      },
    ],
    failed: ['shard-b'],
    merged: { columns: ['id'], rows: [[1], [2]], rowCount: 2, truncated: false, partial: true, order: ['id'] },
    mergeSkipped: null,
    elapsedMs: 8,
  }
  const fanTree = render('sql page result', () =>
    SqlPanel({ t: slotT, sources: shards, ticked: ['shard-a', 'shard-b'], result: fanOut }),
  )
  /* Node order as drawn: walk() visits a node before its children, so its index
     in this list is the reading order on the page. Used below to hold the
     half-applied line where it belongs — after the cards, before the block that
     explains the missing merge. */
  const preorder = (tree) => {
    const seen = []
    walk(tree, (node) => seen.push(node))
    return seen
  }
  if (fanTree) {
    const rows = collect(fanTree, (node) => /dbmcp-sql-source/.test(String(node.props.className)))
    check('sql page: one line per source answer', rows.length === 2, `got ${rows.length}`)
    check(
      'sql page: a failing source is marked as one',
      rows.filter((row) => /is-error/.test(String(row.props.className))).length === 1,
      rows.map((row) => row.props.className).join(' | '),
    )
    const lines = texts(fanTree)
    check(
      'sql page: the failure keeps the sentence the Host sent',
      lines.some((line) => line.includes('connection refused')),
      lines.join('|'),
    )
    check('sql page: the failed set is counted', lines.includes('sql.failed'), lines.join('|'))
    check(
      'sql page: the merged table is drawn with its columns and rows',
      collect(fanTree, (node) => node.props.className === 'dbmcp-sql-table').length === 1 && lines.includes('id') && lines.includes('1'),
      lines.join('|'),
    )
    check('sql page: a merged table that is not the whole answer says so', lines.includes('sql.partial'), lines.join('|'))
    check(
      'sql page: the merged table names itself',
      lines.includes('sql.merged'),
      lines.join('|'),
    )
  }

  /* Five answers — five driver paragraphs, when they failed — push the merged
     table off the screen. The fold buttons are the way back to a readable page,
     and they only exist when there are at least two cards to fold. */
  /* The dictionary stub turns `{n}` into nothing, so the count on a folded card
     is asserted through a stub that spells its slot out — the same trick
     `slotT` uses for the failure sentence. */
  const foldT = (key) => ({ 'audit.rows': '{n} row(s)', 'code.detail': '{text} — {detail}' })[key] || key
  const foldedTree = render('sql page folded cards', () =>
    SqlPanel({
      t: foldT,
      sources: shards,
      ticked: ['shard-a', 'shard-b'],
      result: fanOut,
      foldedCards: ['shard-a', 'shard-b'],
    }),
  )
  if (foldedTree) {
    const cards = collect(foldedTree, (node) => /^dbmcp-sql-source( |$)/.test(String(node.props.className || '')))
    check('sql page: a folded card is marked folded', cards.every((card) => / is-folded/.test(String(card.props.className))), cards.map((c) => c.props.className).join(' | '))
    const foldedLines = texts(foldedTree)
    check(
      'sql page: a folded card drops the explanation it was handing over',
      !foldedLines.some((line) => line.includes('connection refused')),
      foldedLines.join('|'),
    )
    check(
      'sql page: a folded card still names its source and its count',
      foldedLines.includes('shard-a') && foldedLines.includes('2 row(s)') && foldedLines.includes('shard-b'),
      foldedLines.join('|'),
    )    /* The fold control is a button with `aria-expanded`, not a div with a
       cursor: the same contract the Tools page groups keep. */
    const folds = cards.flatMap((card) =>
      collect(card, (node) => /dbmcp-fold/.test(String(node.props.className || ''))),
    )
    check('sql page: every card carries a fold control', folds.length === 2, `got ${folds.length}`)
    check(
      'sql page: a folded card says it is collapsed, without the open arrow',
      folds.every((node) => node.props['aria-expanded'] === false && !/ is-open/.test(String(node.props.className))),
      folds.map((node) => `${node.props['aria-expanded']}/${node.props.className}`).join(' | '),
    )
  }

  /* Two controls, two jobs. The group heading folds the source list; the
     pair beside Run folds the answer blocks. Folding one never folds the other. */
  const buttonsMatching = (tree, text) =>
    collect(tree, (node) => node.type === 'button' && texts(node).join('') === text)
  const foldButtonsIn = (tree) => buttonsMatching(tree, 'sql.foldCards')
  const unfoldButtonsIn = (tree) => buttonsMatching(tree, 'sql.unfoldCards')
  check(
    'sql page: the card pair is drawn once, by Run',
    fanTree && foldButtonsIn(fanTree).length === 1 && unfoldButtonsIn(fanTree).length === 1,
    fanTree ? `fold ${foldButtonsIn(fanTree).length}, unfold ${unfoldButtonsIn(fanTree).length}` : 'no tree',
  )
  check(
    'sql page: the source group has one fold control, drawn by its heading',
    fanTree &&
      collect(fanTree, (node) => String(node.props.className || '') === 'dbmcp-group-head dbmcp-pick-group-head')
        .map((head) => collect(head, (node) => /\bdbmcp-fold\b/.test(String(node.props.className || ''))).length)
        .join('|') === '1' &&
      collect(fanTree, (node) => node.type === 'button' && /^sql\.(fold|unfold)Picks$/.test(texts(node).join(''))).length === 0,
    fanTree ? 'heading fold missing or old list pair still present' : 'no tree',
  )
  check(
    'sql page: the fold pair is not in the card header',
    fanTree && collect(fanTree, (node) => String(node.props.className || '') === 'dbmcp-card-actions').length === 0,
    'the card header still carries actions',
  )
  {
    /* Each pair must land in the row of the thing it acts on, and neither may
       turn up in the other's row. */
    const rows = fanTree
      ? collect(fanTree, (node) => node.type === 'div' && String(node.props.className || '') === 'dbmcp-inline')
          .map((row) => collect(row, (node) => node.type === 'button').map((node) => texts(node).join('')))
      : []
    const withCards = rows.filter((labels) => labels.includes('sql.foldCards'))
    check(
      'sql page: the card pair sits beside Run',
      withCards.length === 1 &&
        withCards[0].some((labels) => labels.includes('sql.run')),
      withCards.map((l) => l.join('+')).join(' | '),
    )
    check(
      'sql page: the card pair never appears beside the tick controls',
      rows.every((labels) => !(labels.includes('sql.foldCards') && labels.includes('sql.pickAll'))),
      rows.map((labels) => labels.join('+')).join(' | '),
    )
  }
  /* One answer needs no switch: the button would fold a page that already fits. */
  const singleAnswer = render('sql page single answer', () =>
    SqlPanel({
      t: slotT,
      sources: shards,
      ticked: ['shard-a'],
      result: {
        ok: true, sql: 'select id from customer', changed: false, partial: false,
        sources: [fanOut.sources[0]],
        failed: [], merged: { columns: ['id'], rows: [[1], [2]], rowCount: 2, truncated: false, partial: false, order: [] },
        mergeSkipped: null, elapsedMs: 4,
      },
    }),
  )
  if (singleAnswer) {
    check(
      'sql page: one answer gets no fold buttons',
      foldButtonsIn(singleAnswer).length === 0 && unfoldButtonsIn(singleAnswer).length === 0,
      `${foldButtonsIn(singleAnswer).length}/${unfoldButtonsIn(singleAnswer).length}`,
    )
  }
  /* The card pair is part of the page, not a decoration on an answer: it is
     drawn before the first run and after a run that answered nothing, because
     those are the two states where a reader is looking at a page with nothing
     to fold and wants to know the switch exists at all. */
  {
    const idle = render('sql page before a run', () => SqlPanel({ t, sources: shards, ticked: ['shard-a', 'shard-b'] }))
    check(
      'sql page: two ticked sources get the card pair before any run',
      idle && foldButtonsIn(idle).length === 1 && unfoldButtonsIn(idle).length === 1,
      idle ? `${foldButtonsIn(idle).length}/${unfoldButtonsIn(idle).length}` : 'no tree',
    )
    const holding = idle
      ? collect(idle, (node) => node.type === 'button' && ['sql.foldCards', 'sql.unfoldCards'].includes(texts(node).join('')))
      : []
    check(
      'sql page: with nothing drawn the card pair holds instead of pretending',
      holding.length === 2 && holding.every((node) => node.props.disabled === true),
      holding.map((node) => String(node.props.disabled)).join('|'),
    )
    /* A run where every source failed draws no cards at all — `sources` is empty
       and the page's own sentence says so. The pair must survive that too, which
       is the case a count of cards could not have covered. */
    const answeredNothing = render('sql page no source answered', () =>
      SqlPanel({
        t,
        sources: shards,
        ticked: ['shard-a', 'shard-b'],
        result: {
          ok: true, sql: 'select id from customer', changed: false, partial: false,
          sources: [], failed: [{ datasource: { id: 'shard-a', name: 'A' } }, { datasource: { id: 'shard-b', name: 'B' } }],
          merged: null, mergeSkipped: 'sql.noSourceAnswered', elapsedMs: 9,
        },
      }),
    )
    check(
      'sql page: a run that answered nothing still shows the card pair',
      answeredNothing && foldButtonsIn(answeredNothing).length === 1 && unfoldButtonsIn(answeredNothing).length === 1,
      answeredNothing ? `${foldButtonsIn(answeredNothing).length}/${unfoldButtonsIn(answeredNothing).length}` : 'no tree',
    )
    /* And one ticked source with no cards is still a page with one thing to
       fold — the card pair stays away, as it does for a single answer. */
    const oneTicked = render('sql page one ticked no run', () => SqlPanel({ t, sources: shards, ticked: ['shard-a'] }))
    check(
      'sql page: one ticked source before a run gets no card pair',
      oneTicked && foldButtonsIn(oneTicked).length === 0 && unfoldButtonsIn(oneTicked).length === 0,
      oneTicked ? `${foldButtonsIn(oneTicked).length}/${unfoldButtonsIn(oneTicked).length}` : 'no tree',
    )
    /* A tick left behind by a source that has since been removed is not a thing
       to fold: the run filters it out, so the count must filter it out too or the
       pair would promise a block that can never arrive. */
    const staleTick = render('sql page stale tick', () => SqlPanel({ t, sources: shards, ticked: ['shard-a', 'gone'] }))
    check(
      'sql page: a tick for a missing source does not count toward the card pair',
      staleTick && foldButtonsIn(staleTick).length === 0 && unfoldButtonsIn(staleTick).length === 0,
      staleTick ? `${foldButtonsIn(staleTick).length}/${unfoldButtonsIn(staleTick).length}` : 'no tree',
    )
  }
  /* The SQL picker is the Data sources list narrowed to its rows: the same
     named groups, the unnamed bucket last, and one fold control per group.
     The open state is passed in from the page, not owned by the picker. */
  const groupedShards = [
    { id: 'shard-a', name: 'A', kind: 'gauss', group: 'gauss' },
    { id: 'shard-b', name: 'B', kind: 'gauss', group: 'gauss' },
    { id: 'shard-f', name: 'F', kind: 'firebird', group: 'firebird' },
    { id: 'shard-u', name: 'U', kind: 'postgres' },
  ]
  const pickerNames = mod.__test.sourceGroupNames(groupedShards, [])
  const pickerTitles = pickerNames.map((name) => name || 'group.unassigned').concat('group.unassigned')
  {
    const toggles = []
    const grouped = sqlPaint('grouped picker', {
      t,
      sources: groupedShards,
      ticked: ['shard-a'],
      collapsed: ['gauss'],
      onToggleGroup: (name) => toggles.push(name),
    })
    const sections = grouped
      ? collect(grouped, (node) => node.type === 'section' && /\bdbmcp-group\b/.test(String(node.props.className || '')))
      : []
    const shape = sections.map((section) => ({
      name: texts(collect(section, (node) => node.props.className === 'dbmcp-group-name')[0] || {}).join(''),
      fold: collect(section, (node) => /\bdbmcp-fold\b/.test(String(node.props.className || '')))[0],
      box: collect(section, (node) => /\bdbmcp-group-pick\b/.test(String(node.props.className || '')))[0],
      rows: collect(section, (node) => /\bdbmcp-item-pick\b/.test(String(node.props.className || ''))).length,
    }))
    check(
      'sql picker: one heading per group, named groups and the unnamed bucket',
      shape.map((entry) => entry.name).join('|') === pickerTitles.join('|'),
      `${shape.map((entry) => entry.name).join('|')} vs ${pickerTitles.join('|')}`,
    )
    check(
      'sql picker: each group heading carries one fold control',
      shape.length === 3 && shape.every((entry) => entry.fold && entry.fold.type === 'button'),
      shape.map((entry) => (entry.fold ? entry.fold.type : 'missing')).join('|'),
    )
    check(
      'sql picker: each group heading carries one select-all checkbox',
      shape.length === 3 &&
        shape.every(
          (entry) =>
            entry.box &&
            entry.box.type === 'input' &&
            entry.box.props.type === 'checkbox' &&
            entry.box.props.className === 'dbmcp-group-pick',
        ),
      shape.map((entry) => (entry.box ? `${entry.box.type}:${entry.box.props.type}` : 'missing')).join('|'),
    )
    const pickerOrder = pickerNames.concat('')
    const expandedInOrder = shape.map((entry) => entry.fold && entry.fold.props['aria-expanded']).join('|')
    const expectedExpanded = pickerOrder.map((name) => name !== 'gauss').join('|')
    check(
      'sql picker: the page collapsed set decides which groups are open',
      expandedInOrder === expectedExpanded,
      `${expandedInOrder} vs ${expectedExpanded}`,
    )
    const rowsInOrder = shape.map((entry) => entry.rows).join('|')
    const expectedRows = pickerOrder.map((name) => (name === 'gauss' ? 0 : name === 'firebird' ? 1 : 1)).join('|')
    check(
      'sql picker: a folded group hides only its own rows',
      rowsInOrder === expectedRows,
      `${rowsInOrder} vs ${expectedRows}`,
    )
    for (const entry of shape) {
      if (entry.fold && typeof entry.fold.props.onClick === 'function') entry.fold.props.onClick()
    }
    const groupNamesForClicks = pickerNames.concat('')
    check(
      'sql picker: clicking a group fold asks the shared page state to flip that group',
      toggles.length === 3 && toggles.every((name, index) => name === groupNamesForClicks[index]),
      JSON.stringify(toggles),
    )
    check(
      'sql picker: clicking does not flip a private copy of the state',
      shape.map((entry) => entry.fold && entry.fold.props['aria-expanded']).join('|') === expectedExpanded,
      shape.map((entry) => entry.fold && entry.fold.props['aria-expanded']).join('|'),
    )
  }
  {
    const boxesOf = (tree) =>
      collect(tree, (node) => node.type === 'input' && node.props.className === 'dbmcp-group-pick')
    const boxClicks = []
    const partial = sqlPaint('group select partial', {
      t,
      sources: groupedShards,
      ticked: ['shard-a'],
      onTicked: (next) => boxClicks.push(next),
    })
    const partialBoxes = boxesOf(partial)
    check(
      'sql picker: a group box is checked only when every row in it is ticked',
      partial &&
        partialBoxes.length === 3 &&
        partialBoxes.map((box) => box.props.checked).join('|') === 'false|false|false',
      partialBoxes.map((box) => box.props.checked).join('|'),
    )
    /* pickerOrder is alphabetical: firebird, gauss, ungrouped. */
    if (partialBoxes[1] && typeof partialBoxes[1].props.onChange === 'function') partialBoxes[1].props.onChange()
    const full = sqlPaint('group select full', {
      t,
      sources: groupedShards,
      ticked: ['shard-a', 'shard-b', 'shard-u'],
      onTicked: (next) => boxClicks.push(next),
      busy: true,
    })
    const fullBoxes = boxesOf(full)
    check(
      'sql picker: a group box reflects its group without claiming another, and busy disables it',
      full &&
        fullBoxes.length === 3 &&
        fullBoxes.map((box) => box.props.checked).join('|') === 'false|true|true' &&
        fullBoxes.every((box) => box.props.disabled === true),
      fullBoxes.map((box) => `${box.props.checked}:${box.props.disabled}`).join('|'),
    )
    const selected = sqlPaint('group select clear', {
      t,
      sources: groupedShards,
      ticked: ['shard-a', 'shard-b', 'shard-u'],
      onTicked: (next) => boxClicks.push(next),
    })
    const selectedBoxes = boxesOf(selected)
    if (selectedBoxes[1] && typeof selectedBoxes[1].props.onChange === 'function') selectedBoxes[1].props.onChange()
    if (selectedBoxes[2] && typeof selectedBoxes[2].props.onChange === 'function') selectedBoxes[2].props.onChange()
    const narrowed = sqlPaint('group select narrowed', {
      t,
      sources: groupedShards,
      ticked: ['shard-a'],
      sourceQuery: 'shard-b',
      onTicked: (next) => boxClicks.push(next),
    })
    const narrowedBoxes = boxesOf(narrowed)
    if (narrowedBoxes[0] && typeof narrowedBoxes[0].props.onChange === 'function') narrowedBoxes[0].props.onChange()
    check(
      'sql picker: group boxes tick the rest of a group and clear only that group',
      JSON.stringify(boxClicks.slice(0, 4)) ===
        JSON.stringify([
          ['shard-a', 'shard-b'],
          ['shard-u'],
          ['shard-a', 'shard-b'],
          ['shard-a', 'shard-b'],
        ]),
      JSON.stringify(boxClicks),
    )
    check(
      'sql picker: a narrowed group box leaves hidden sources and their ticks alone',
      Boolean(narrowed) && narrowedBoxes.length === 1,
      narrowed ? `${narrowedBoxes.length} boxes` : 'no tree',
    )
  }
  {
    /* A table whose sources were never grouped keeps the plain list it had
       before grouping existed: no heading for one unnamed bucket. */
    const allLoose = sqlPaint('only ungrouped', {
      t,
      sources: [{ id: 'one', name: 'One', kind: 'sqlite' }, { id: 'two', name: 'Two', kind: 'sqlite' }],
    })
    check(
      'sql picker: an all-ungrouped list has no group headings',
      allLoose &&
        collect(allLoose, (node) => /\bdbmcp-group-head\b/.test(String(node.props.className || ''))).length === 0 &&
        collect(allLoose, (node) => /\bdbmcp-item-pick\b/.test(String(node.props.className || ''))).length === 2,
      allLoose ? 'headings present or rows missing' : 'no tree',
    )
  }
  {
    /* Every grouped list renames through the same shared control. The SQL
       picker used to draw its own headings and only fold them. */
    const edits = []
    let saves = 0
    let cancels = 0
    const tools = {
      editingGroup: null,
      setEditingGroup: (value) => {
        if (value === null) cancels += 1
        else edits.push(value)
      },
      renameGroup: () => {
        saves += 1
      },
      removeGroup: () => {},
      pendingGroupDelete: null,
      setPendingGroupDelete: () => {},
    }
    const idle = sqlPaint('group rename idle', { t, sources: groupedShards, groupTools: tools })
    const gaussName = collect(idle, (node) => node.props.className === 'dbmcp-group-name is-renamable').find((node) =>
      texts(node).includes('gauss'),
    )
    check('sql picker: a named group title is renamable', Boolean(gaussName) && typeof gaussName.props.onDoubleClick === 'function')
    if (gaussName) gaussName.props.onDoubleClick()
    check(
      'sql picker: double-click asks for an edit of that group',
      edits.length === 1 && edits[0].from === 'gauss' && edits[0].name === 'gauss',
      JSON.stringify(edits),
    )
    const editingTools = { ...tools, editingGroup: { from: 'gauss', name: 'gauss-prod' } }
    const editing = sqlPaint('group rename editing', { t, sources: groupedShards, groupTools: editingTools })
    const form = collect(
      editing,
      (node) => node.type === 'form' && node.props.className === 'dbmcp-group-edit',
    )[0]
    const box = form ? collect(form, (node) => node.type === 'input' && node.props.className === 'dbmcp-input')[0] : null
    check(
      'sql picker: the group title turns into the shared rename form',
      Boolean(form) && Boolean(box) && box.props.value === 'gauss-prod',
    )
    if (box) box.props.onChange({ target: { value: 'gauss-next' } })
    check(
      'sql picker: typing in the rename box keeps the original group as the source',
      edits.length === 2 && edits[1].from === 'gauss' && edits[1].name === 'gauss-next',
      JSON.stringify(edits),
    )
    let prevented = false
    if (form) form.props.onSubmit({ preventDefault: () => { prevented = true } })
    check('sql picker: submitting the rename form saves the group', prevented && saves === 1, `prevented ${prevented}, saves ${saves}`)
    if (box) box.props.onKeyDown({ key: 'Escape' })
    const cancel = form
      ? collect(form, (node) => node.type === 'button' && texts(node).join('') === 'group.cancel')[0]
      : null
    if (cancel && typeof cancel.props.onClick === 'function') cancel.props.onClick()
    check('sql picker: Escape and cancel both leave rename mode', cancels === 2, `cancels ${cancels}`)
    check(
      'sql picker: group management stays fold and rename, with no delete button',
      Boolean(idle) && collect(idle, (node) => node.props.className === 'dbmcp-group-actions').length === 0,
    )
    const deleteTools = { ...editingTools, editingGroup: null }
    const managed = mod.__test.SourceGroupList({
      t,
      sections: [{ name: 'gauss', items: groupedShards.slice(0, 2) }],
      collapsed: [],
      checkedIds: ['shard-a'],
      onToggleGroup: () => {},
      onToggleGroupItems: () => {},
      renderItem: (source) => ({ type: 'row', props: { key: source.id }, children: [] }),
      groupTools: deleteTools,
      allowDelete: true,
    })
    check(
      'group list: the Data sources page keeps its two-step delete control',
      collect(managed, (node) => node.props.className === 'dbmcp-group-actions').length === 1,
    )
  }
  /* Wiring: the page owns the collapsed set and hands it, with the same
     flipper the Data sources list uses, to the SQL picker. */
  check(
    'panels: the SQL picker reads and writes the shared collapsed groups',
    /h\(SqlPanel,\s*\{[\s\S]{0,2500}?collapsed,\s*onToggleGroup:\s*toggleFolded/.test(appSource),
    'SqlPanel is not wired to collapsed/toggleFolded',
  )
  check(
    'panels: the SQL panel carries no private source-fold state',
    !/sqlPicksFolded|pickFolded|onPickFold/.test(appSource),
    'old private picker fold state remains',
  )
  check(
    'panels: the SQL picker receives the shared group rename callbacks',
    /h\(SqlPanel,\s*\{[\s\S]{0,1800}?groupTools:\s*sourceGroupTools/.test(appSource),
    'SqlPanel is not wired to sourceGroupTools',
  )

  /* Two sources answered the same question and their answers sit on the page
     one after another. Without a boundary the second card's id reads as a
     continuation of the first card's numbers. */
  const sourceRule = (source.match(/\.dbmcp-sql-source \{([^}]*)\}/) || [])[1] || ''
  /* The exact token, not merely "some border": a rule that named any colour at
     all would pass a `/border: 1px solid/` test, and a literal hex would sit
     beside the theme instead of following it. */
  check(
    'sql page: a source answer is edged in the panel border token',
    /border: 1px solid var\(--dsw-alias-border-l1\)/.test(sourceRule),
    sourceRule,
  )
  check('sql page: the block has padding of its own', /padding: /.test(sourceRule), sourceRule)
  const errorRule = (source.match(/\.dbmcp-sql-source\.is-error \{([^}]*)\}/) || [])[1] || ''
  check(
    'sql page: a failed block is edged in the error colour',
    /border-color: var\(--dsw-alias-state-error-primary\)/.test(errorRule),
    errorRule,
  )
  check(
    'sql page: two blocks do not touch',
    /\.dbmcp-sql-source \+ \.dbmcp-sql-source \{([^}]*)\}/.test(source) &&
      /margin-top: /.test((source.match(/\.dbmcp-sql-source \+ \.dbmcp-sql-source \{([^}]*)\}/) || [])[1] || ''),
    'no stacking rule',
  )

  /* A cut list read as a total is the bug the reader reported: `count(*)` said
     304 and the card said 200. The card now says which number is a cut. */
  const cutOut = {
    ok: true,
    sql: 'select id from customer',
    changed: false,
    partial: true,
    sources: [
      { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: ['id'], rows: [[1]], rowCount: 1, truncated: true, elapsedMs: 4 },
      { datasource: { id: 'shard-b', name: 'B', kind: 'gauss' }, ok: true, columns: ['id'], rows: [[1], [2]], rowCount: 2, truncated: false, elapsedMs: 5 },
    ],
    failed: [],
    merged: null,
    mergeSkipped: 'a statement that changes data returns no rows to merge',
    elapsedMs: 9,
  }
  const cutTree = render('sql page cut source', () => SqlPanel({ t, sources: shards, ticked: ['shard-a', 'shard-b'], result: cutOut }))
  if (cutTree) {
    const cutLines = texts(cutTree)
    /* The note is appended to the card's own readout line — `200 row(s)
       (truncated)` — so it arrives as part of that line's text rather than as a
       node of its own; a substring is the honest reading of the same fact. */
    check('sql page: a cut source says it was cut', cutLines.some((line) => line.includes('sql.truncated')), cutLines.join('|'))
    const blocks = collect(cutTree, (node) => /^dbmcp-sql-source( |$)/.test(String(node.props.className || '')))
    const marked = blocks.filter((node) => texts(node).some((line) => line.includes('sql.truncated')))
    check(
      'sql page: only the cut card is marked, not the whole page',
      marked.length === 1 && texts(marked[0]).includes('shard-a'),
      `${marked.length} — ${marked.map((node) => texts(node).join('/')).join(' | ')}`,
    )
  }

  /* The page used to borrow the Tools page's 200 — a number chosen for what the
     agent may read back, applied here as if it were the size of the database.
     It is the page's own number now, and it says so in a box. */
  const capInputs = collect(plain, (node) => node.type === 'input' && node.props.type === 'number')
  check('sql page: the row cap is a number box', capInputs.length === 1, `got ${capInputs.length}`)
  check(
    'sql page: the row cap box is bounded like the server is',
    String((capInputs[0] || { props: {} }).props.min) === '1' && String((capInputs[0] || { props: {} }).props.max) === '2000',
    `${(capInputs[0] || { props: {} }).props.min}..${(capInputs[0] || { props: {} }).props.max}`,
  )
  check(
    'sql page: the row cap defaults to the hard limit',
    Number((capInputs[0] || { props: {} }).props.value) === 2000,
    String((capInputs[0] || { props: {} }).props.value),
  )
  const { sqlRowCap } = mod.__test
  if (typeof sqlRowCap !== 'function') {
    check('sql page: the row cap is a testable derivation', false, 'sqlRowCap missing')
  } else {
    const cases = [
      ['', 2000],
      ['0', 1],
      ['-5', 1],
      ['12.7', 12],
      ['abc', 2000],
      ['999999', 2000],
      ['50', 50],
    ]
    const wrong = cases.filter(([typed, want]) => sqlRowCap(typed) !== want)
    check('sql page: a typed row cap lands inside 1..2000', wrong.length === 0, JSON.stringify(wrong))
  }
  /* The box exists, and typing in it has to reach the page's own owner: a box
     with no handler is a number the reader can change that changes nothing. */
  check(
    'sql page: a typed row cap reaches the page it belongs to',
    (() => {
      let typed = null
      const tree = render('sql page row cap entry', () =>
        SqlPanel({ t, sources: shards, rows: '2000', onRows: (value) => { typed = value } }),
      )
      if (!tree) return false
      const box = collect(tree, (node) => node.type === 'input' && node.props.type === 'number')[0]
      if (!box || typeof box.props.onChange !== 'function') return false
      box.props.onChange({ target: { value: '50' } })
      return typed === '50'
    })(),
    'the row cap box is not wired to the panel',
  )
  check(
    'sql page: the request sends the clamped cap, not the raw text',
    (() => {
      const body = source.slice(source.indexOf('const runSql = async'), source.indexOf('const renderSql = '))
      return /max_rows: sqlRowCap\(sqlRows\)/.test(body) && !/sqlMaxRows/.test(source)
    })(),
    source.slice(source.indexOf('const runSql = async')).slice(0, 200),
  )

  /* A changing statement answers with a count, not a result set, so the merge is
     skipped on purpose — and saying why is the difference between "nothing to
     show" and "it worked". */
  const changedTree = render('sql page changed', () =>
    SqlPanel({
      t,
      sources: shards,
      ticked: ['shard-a', 'shard-b'],
      result: {
        ok: true,
        sql: 'update customer set note = null',
        changed: true,
        partial: true,
        sources: [
          { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: [], rows: [], rowCount: 0, truncated: false, affectedRows: 3, elapsedMs: 4 },
          { datasource: { id: 'shard-b', name: 'B', kind: 'gauss' }, ok: true, columns: [], rows: [], rowCount: 0, truncated: false, affectedRows: 0, elapsedMs: 5 },
        ],
        failed: [],
        merged: null,
        mergeSkipped: 'a statement that changes data returns no rows to merge',
        elapsedMs: 9,
      },
    }),
  )
  if (changedTree) {
    const lines = texts(changedTree)
    check('sql page: a skipped merge says why instead of drawing an empty table', lines.includes('sql.skipped'), lines.join('|'))
    check(
      'sql page: the reason the merge was skipped is quoted verbatim',
      lines.some((line) => line.includes('returns no rows to merge')),
      lines.join('|'),
    )
    check(
      'sql page: a changing statement reports what it changed',
      lines.includes('3') && lines.includes('0'),
      lines.join('|'),
    )
    check('sql page: no merged table is drawn when none was built', collect(changedTree, (node) => node.props.className === 'dbmcp-sql-table').length === 0)
  }

  /* The one outcome on this page nobody should have to reconstruct: a change
     that landed on some sources and not on others. The server already says
     `partial: true` for a change, but a change has no merged table — so the
     merged pill can never appear where it matters, and each card on its own
     reads as its own small success or failure. The counts are spelled out. */
  const halfT = (key) =>
    ({ 'sql.halfApplied': '{failed} of {total} source(s) did not apply the change' })[key] || key
  const halfTree = render('sql page half applied', () =>
    SqlPanel({
      t: halfT,
      sources: shards,
      ticked: ['shard-a', 'shard-b'],
      result: {
        ok: true,
        sql: 'insert into ledger values (999, 0.00)',
        changed: true,
        partial: true,
        sources: [
          { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: [], rows: [], rowCount: 0, truncated: false, affectedRows: 1, elapsedMs: 4 },
          { datasource: { id: 'shard-b', name: 'B', kind: 'gauss' }, ok: false, error: { code: 'db_error', message: 'duplicate key value' } },
        ],
        failed: ['shard-b'],
        merged: null,
        mergeSkipped: 'a statement that changes data returns no rows to merge',
        elapsedMs: 9,
      },
    }),
  )
  if (halfTree) {
    const hints = collect(
      halfTree,
      (node) =>
        String(node.props.className || '') === 'dbmcp-hint dbmcp-edge-error' &&
        (node.children || []).some((child) => String(child).includes('source(s) did not apply')),
    )
    check(
      'sql page: a change that landed on some sources says so, with the counts',
      hints.length === 1 && String(hints[0].children.join('')) === '1 of 2 source(s) did not apply the change',
      `${hints.length} — ${hints.map((node) => String(node.children.join(''))).join(' | ')}`,
    )
    /* Where it sits matters as much as that it is drawn: it has to be read
       after the two cards it summarises and before the line explaining the
       missing merged table, or the reader meets the cards first and has to
       reconcile them alone. */
    const order = preorder(halfTree)
    const isCard = order.map((node) => /dbmcp-sql-source/.test(String(node.props.className || '')))
    const lastCard = isCard.lastIndexOf(true)
    const firstCard = isCard.indexOf(true)
    const hintAt = hints.length === 1 ? order.indexOf(hints[0]) : -1
    const skippedAt = order.findIndex(
      (node) =>
        String(node.props.className || '') === 'dbmcp-hint' &&
        (node.children || []).some((child) => String(child).includes('returns no rows to merge')),
    )
    check(
      'sql page: the half-applied line sits after the cards and before the skipped-merge line',
      hintAt > lastCard && skippedAt > hintAt && firstCard >= 0,
      `cards ${firstCard}..${lastCard}, hint ${hintAt}, skipped ${skippedAt}`,
    )
  }

  /* Not every change is a half one, and a read that lost a source is already
     the merged table's `partial` pill — the line is for the change only. */
  const wholeTree = render('sql page changed whole', () =>
    SqlPanel({
      t: halfT,
      sources: shards,
      ticked: ['shard-a', 'shard-b'],
      result: {
        ok: true,
        sql: 'update customer set note = null',
        changed: true,
        partial: false,
        sources: [
          { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: [], rows: [], rowCount: 0, truncated: false, affectedRows: 3, elapsedMs: 4 },
          { datasource: { id: 'shard-b', name: 'B', kind: 'gauss' }, ok: true, columns: [], rows: [], rowCount: 0, truncated: false, affectedRows: 1, elapsedMs: 5 },
        ],
        failed: [],
        merged: null,
        mergeSkipped: 'a statement that changes data returns no rows to merge',
        elapsedMs: 9,
      },
    }),
  )
  if (wholeTree) {
    check(
      'sql page: a change every source applied draws no half-applied line',
      texts(wholeTree).every((line) => !line.includes('did not apply')),
      texts(wholeTree).join('|'),
    )
  }
  const readPartial = {
    ...fanOut,
    changed: false,
    partial: true,
  }
  const readTree = render('sql page read partial', () =>
    SqlPanel({ t: halfT, sources: shards, ticked: ['shard-a', 'shard-b'], result: readPartial }),
  )
  if (readTree) {
    check(
      'sql page: a partial read keeps its merged pill and draws no half-applied line',
      texts(readTree).every((line) => !line.includes('did not apply')),
      texts(readTree).join('|'),
    )
  }

  /* The other reason a merge is skipped: the two sources answered with
     different columns. No merged table can be built from them, so each
     source's own answer is the only place its rows are visible at all —
     without that, a reader whose shards disagree sees counts and no data. */
  const splitTree = render('sql page split columns', () =>
    SqlPanel({
      t,
      sources: shards,
      ticked: ['shard-a', 'shard-b'],
      result: {
        ok: true,
        sql: 'select * from customer',
        changed: false,
        partial: false,
        sources: [
          { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: ['id', 'name'], rows: [[1, 'ann']], rowCount: 1, truncated: false, elapsedMs: 4 },
          { datasource: { id: 'shard-b', name: 'B', kind: 'gauss' }, ok: true, columns: ['id', 'email'], rows: [[2, 'bo@x']], rowCount: 1, truncated: false, elapsedMs: 5 },
        ],
        failed: [],
        merged: null,
        mergeSkipped: 'shard-a returned id,name while shard-b returned id,email',
        elapsedMs: 9,
      },
    }),
  )
  if (splitTree) {
    const lines = texts(splitTree)
    check('sql page: a split merge still explains itself', lines.includes('sql.skipped'), lines.join('|'))
    check(
      'sql page: an unmergeable answer keeps each source row visible',
      collect(splitTree, (node) => node.props.className === 'dbmcp-sql-own-table').length === 2,
      String(collect(splitTree, (node) => node.props.className === 'dbmcp-sql-own-table').length),
    )
    check(
      'sql page: only the merged table carries the merged class',
      collect(splitTree, (node) => node.props.className === 'dbmcp-sql-table').length === 0,
    )
  }

  /* An all-fail fan-out is `ok: false` *with* a full `sources` array, so the
     per-source detail exists and the panel is the only place it can be read.
     Clearing the result on that shape left a reader with one flattened
     sentence and no card saying which source said what. */
  const allFailText = 'no source answered: shard-a: connection refused; shard-b: connection refused'
  const allFail = {
    ok: false,
    error: { code: 'db_error', message: allFailText },
    sql: 'select id from customer',
    changed: false,
    partial: true,
    sources: [
      { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: false, error: { code: 'connection_error', message: 'connection refused' } },
      { datasource: { id: 'shard-b', name: 'B', kind: 'gauss' }, ok: false, error: { code: 'connection_error', message: 'connection refused' } },
    ],
    failed: ['shard-a', 'shard-b'],
    merged: null,
    mergeSkipped: 'no source answered',
    elapsedMs: 5,
  }
  const allFailTree = render('sql page all fail', () =>
    SqlPanel({ t, sources: shards, ticked: ['shard-a', 'shard-b'], error: allFailText, result: allFail }),
  )
  if (allFailTree) {
    const lines = texts(allFailTree)
    const cards = collect(allFailTree, (node) => /^dbmcp-sql-source( |$)/.test(String(node.props.className || '')))
    const failedCards = cards.filter((node) => / is-error/.test(String(node.props.className || '')))
    check('sql page: an all-fail answer still draws its summary line', lines.includes(allFailText), lines.join('|'))
    check('sql page: an all-fail answer keeps a card per source', cards.length === 2, String(cards.length))
    check(
      'sql page: every card of an all-fail answer is marked failed',
      failedCards.length === 2,
      cards.map((node) => String(node.props.className)).join(','),
    )
    check(
      'sql page: an all-fail answer says no merge was built',
      lines.includes('sql.skipped'),
      lines.join('|'),
    )
  }
  /* The panel can draw that shape; the run has to keep it. An all-fail answer
     is `ok: false` *with* the per-source array, so clearing the result on the
     flag threw away the only place its detail was readable. */
  check(
    'sql page: a failed run keeps the answer it was given',
    (() => {
      const body = source.slice(source.indexOf('const runSql = async'), source.indexOf('const renderSql = '))
      return /if \(payload && payload\.ok === false\) \{[\s\S]{0,900}?setSqlResult\(payload\)/.test(body)
    })(),
    (source.slice(source.indexOf('const runSql = async'), source.indexOf('const renderSql = '))
      .match(/if \(payload && payload\.ok === false\) \{[\s\S]{0,900}/) || [''])[0].slice(0, 300),
  )

  /* Both halves of the table go through one cell renderer, because the agent
     already prints NULL for a cell the row did not fill (`src/tools.js`
     `tableText`). `String(value)` printed `null` here and `undefined` for a
     short row — the same table telling two stories. */
  const nullTree = render('sql page null cells', () =>
    SqlPanel({
      t,
      sources: shards,
      ticked: ['shard-a'],
      result: {
        ok: true,
        sql: 'select id, note from customer',
        changed: false,
        partial: false,
        sources: [
          { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: ['id', 'note'], rows: [[1, null], [2]], rowCount: 2, truncated: false, elapsedMs: 3 },
        ],
        failed: [],
        merged: { columns: ['id', 'note'], rows: [[1, null], [2]], rowCount: 2, truncated: false, partial: false, order: [] },
        mergeSkipped: null,
        elapsedMs: 3,
      },
    }),
  )
  if (nullTree) {
    const lines = texts(nullTree)
    check(
      'sql page: a null cell prints NULL, like the agent-side table',
      lines.filter((line) => line === 'NULL').length === 2,
      JSON.stringify(lines),
    )
    check(
      'sql page: no cell prints a bare null or undefined',
      !lines.includes('null') && !lines.includes('undefined'),
      JSON.stringify(lines),
    )
  }

  /* The route is the narrow end: the page posts named fields and nothing else,
     and a zero-tick run never reaches the wire. */
  const sqlLogic = source.slice(
    source.indexOf('const runSql = async'),
    source.indexOf('const renderSql = '),
  )
  check(
    'sql page: it posts to its own route',
    /apiPost\('\/sql', \{/.test(sqlLogic),
    sqlLogic.slice(0, 120),
  )
  check(
    'sql page: it names the sources it was told to run on',
    /datasources: sqlTargets/.test(sqlLogic),
    sqlLogic.slice(0, 160),
  )
  /* Ruling 1 in the plan ledger: the page no longer sorts on the server, so the
     sort list stops travelling — the merge still does, and a browser-side sort
     is a later task. */
  check(
    'sql page: the merge travels with the request, and no server-side sort does',
    /merge: true/.test(sqlLogic) && !/order_by/.test(sqlLogic),
    sqlLogic.slice(0, 200),
  )
  check(
    'sql page: the consent checkbox is forwarded as it stands',
    /confirm_no_transaction: sqlConsent/.test(sqlLogic),
    sqlLogic.slice(0, 240),
  )
  check(
    'sql page: nothing ticked is a local sentence, not a request',
    /if \(!sqlTargets\.length\)/.test(sqlLogic) && /t\('sql\.noSource'\)/.test(sqlLogic),
    sqlLogic.slice(0, 120),
  )

  /* A tick is persisted, and a source can be deleted in another tab while it
     stands. Posting the stale id fails the whole run with `unknown
     datasource`, which is a sentence about the page's own bookkeeping — the
     right answer is to drop the id and run on what still exists. */
  const { sqlTargetsFor } = mod.__test
  if (typeof sqlTargetsFor !== 'function') {
    check('sql page: the posted target list is a testable derivation', false, 'sqlTargetsFor missing')
  } else {
    check(
      'sql page: a ticked source that is gone is dropped from the posted list',
      JSON.stringify(sqlTargetsFor(['shard-a', 'gone'], [{ id: 'shard-a' }, { id: 'shard-b' }])) === '["shard-a"]',
      JSON.stringify(sqlTargetsFor(['shard-a', 'gone'], [{ id: 'shard-a' }, { id: 'shard-b' }])),
    )
    check(
      'sql page: the live order is the ticked order, not the source order',
      JSON.stringify(sqlTargetsFor(['shard-b', 'shard-a'], [{ id: 'shard-a' }, { id: 'shard-b' }])) === '["shard-b","shard-a"]',
      JSON.stringify(sqlTargetsFor(['shard-b', 'shard-a'], [{ id: 'shard-a' }, { id: 'shard-b' }])),
    )
    check(
      'sql page: every tick stale is an empty list, so the run refuses',
      sqlTargetsFor(['gone'], [{ id: 'shard-a' }]).length === 0,
      JSON.stringify(sqlTargetsFor(['gone'], [{ id: 'shard-a' }])),
    )
    check(
      'sql page: the run derives its targets through it',
      /const sqlTargets = sqlTargetsFor\(sqlTicked, sources\)/.test(sqlLogic),
      sqlLogic.slice(0, 200),
    )
  }
  check(
    'sql page: it is its own tab, between trace and share',
    mod.__test.TABS.map((tab) => tab.id).indexOf('sql') === 10 &&
      mod.__test.tabLabel((key) => key, 'sql') === 'tab.sql',
    mod.__test.TABS.map((tab) => tab.id).join(','),
  )
  check('sql page: the page renders on its own tab', /tab !== 'sql' \? null : renderSql\(\)/.test(source))
  /* The fold state is the page's own, like the sort: a new answer replaces the
     cards, so the folded set starts empty with every other view setting. */
  check(
    'sql page: a new answer unfolds the cards again',
    /setSqlFoldedCards\(\[\]\)/.test(
      source.slice(source.indexOf('const setSqlResult'), source.indexOf('const [sqlBusy')),
    ),
    'setSqlResult leaves the folded cards folded',
  )
  /* The two buttons must store a whole list, not toggle one card: pressing
     "Fold all" has to reach every card the answer has, including the ones the
     reader never touched. */
  check(
    'sql page: fold all folds every card on screen',
    /onFoldAll: \(folded\) => \{/.test(source) &&
      /answers\.map\(\(entry, index\) => String\(\(\(entry\.datasource \|\| \{\}\)\.id\) \|\| index\)\)/.test(source) &&
      /folded \? answers\.map/.test(source),
    'the fold-all handler does not derive the card ids from the answer',
  )

  /* A textarea with only `.dbmcp-input` inherits the base box rule and nothing
     else: no height, and a proportional font. */
  const sqlRule = (source.match(/\.dbmcp-sql-text \{([^}]*)\}/) || [])[1] || ''
  check('sql page: the statement box has a rule of its own', sqlRule !== '', 'no .dbmcp-sql-text rule')
  check('sql page: it is tall enough to type in', /min-height: \d+px/.test(sqlRule), sqlRule)
  check('sql page: it can be made taller', /resize: vertical/.test(sqlRule), sqlRule)
  check('sql page: it is set in a monospaced face', /font-family: ui-monospace/.test(sqlRule), sqlRule)
  check('sql page: its lines have room for wrapped SQL', /line-height: /.test(sqlRule), sqlRule)
  /* Both result tables are the same table seen twice, so one rule covers both —
     and without it they render as bare HTML next to tables that all have
     their own rule. */
  const sqlTableRule =
    (source.match(/\.dbmcp-sql-table,\s*\n\s*\.dbmcp-sql-own-table \{([^}]*)\}/) || [])[1] || ''
  check('sql page: the result tables have a rule', sqlTableRule !== '', 'no shared sql table rule')
  check('sql page: a result table fills its card', /width: 100%/.test(sqlTableRule), sqlTableRule)
  check('sql page: a result table has no gaps between cells', /border-collapse: collapse/.test(sqlTableRule), sqlTableRule)
  check('sql page: a result table is set like the other tables', /font-size: 12px/.test(sqlTableRule), sqlTableRule)
  /* A `select *` over a wide table is wider than the card. The wrapper
     scrolls, the way the schema grid's does, instead of pushing columns off
     the panel edge. */
  const sqlWrapRule = (source.match(/\.dbmcp-sql-tablewrap \{([^}]*)\}/) || [])[1] || ''
  check('sql page: the wrapper itself does not scroll sideways', !/overflow-x: auto/.test(sqlWrapRule), sqlWrapRule)
  /* The header stays put and the rows scroll under it. That takes three boxes:
     a clip holding the header table, the rows' own vertical scroller, and one
     horizontal bar between them. Each is checked for the overflow that makes it
     what it is, because a rule without it silently collapses back to a plain
     overflowing table. */
  const sqlHeadWrapRule = (source.match(/\.dbmcp-sql-headwrap \{([^}]*)\}/) || [])[1] || ''
  check('sql page: the header clip never scrolls up and hides its own bars', /overflow: hidden/.test(sqlHeadWrapRule), sqlHeadWrapRule)
  const sqlHeadTableRule = (source.match(/\.dbmcp-sql-headtable \{([^}]*)\}/) || [])[1] || ''
  check(
    'sql page: the header table is the same table with fixed columns',
    /table-layout: fixed/.test(sqlHeadTableRule) && /border-collapse: collapse/.test(sqlHeadTableRule) && /font-size: 12px/.test(sqlHeadTableRule),
    sqlHeadTableRule,
  )
  const sqlScrollRule = (source.match(/\.dbmcp-sql-scroll \{([^}]*)\}/) || [])[1] || ''
  check(
    'sql page: the rows scroll vertically in their own box, sideways hidden',
    /overflow-y: auto/.test(sqlScrollRule) && /overflow-x: hidden/.test(sqlScrollRule),
    sqlScrollRule,
  )
  check('sql page: a tall result stops at a screen height', /max-height: 520px/.test(sqlScrollRule), sqlScrollRule)
  const sqlBarRule = (source.match(/\.dbmcp-sql-hscroll \{([^}]*)\}/) || [])[1] || ''
  check(
    'sql page: the one horizontal scrollbar is an element of its own',
    /overflow-x: auto/.test(sqlBarRule) && /overflow-y: hidden/.test(sqlBarRule),
    sqlBarRule,
  )
  const sqlBarInRule = (source.match(/\.dbmcp-sql-hscroll-in \{([^}]*)\}/) || [])[1] || ''
  check(
    'sql page: the horizontal bar gets its span from a spacer, not from the rows',
    /height: 1px/.test(sqlBarInRule),
    sqlBarInRule,
  )
  /* The narrow-panel query drops the inner height so the table grows with the
     page instead of in a 520px window of its own. */
  check(
    'sql page: a narrow panel lets the rows grow with the page',
    /@container \(max-width: 560px\) \{[\s\S]*\.dbmcp-sql-scroll \{\s*\n\s*max-height: none;/.test(source),
    'the narrow query does not lift the sql scroll cap',
  )
  check(
    'sql page: the table is drawn inside that wrapper',
    collect(fanTree, (node) => node.props.className === 'dbmcp-sql-tablewrap').length === 1,
    String(collect(fanTree, (node) => node.props.className === 'dbmcp-sql-tablewrap').length),
  )
  /* Which box holds what. The header cells live only in the header table, which
     sits outside the rows' scroller; the rows' own table carries no header. If
     the header were still inside the scroller it would scroll away with the
     rows, and the whole structure would be for nothing. */
  const headWrapNodes = collect(fanTree, (node) => node.props.className === 'dbmcp-sql-headwrap')
  const scrollNodes = collect(fanTree, (node) => node.props.className === 'dbmcp-sql-scroll')
  const barNodes = collect(fanTree, (node) => node.props.className === 'dbmcp-sql-hscroll')
  const headerTable = collect(fanTree, (node) => node.type === 'table' && node.props.className === 'dbmcp-sql-headtable')[0]
  check(
    'sql page: one header clip, one bar, one row scroller',
    headWrapNodes.length === 1 && scrollNodes.length === 1 && barNodes.length === 1,
    `${headWrapNodes.length}/${barNodes.length}/${scrollNodes.length}`,
  )
  check(
    'sql page: the header row lives in the header table, not in the scrolling rows',
    Boolean(headerTable) &&
    collect(headerTable, (node) => node.type === 'th').length >= 1 &&
      scrollNodes.length === 1 &&
      collect(scrollNodes[0], (node) => node.type === 'th').length === 0 &&
      collect(scrollNodes[0], (node) => node.type === 'thead').length === 0,
    headerTable ? `${collect(headerTable, (node) => node.type === 'th').length} header cells` : 'no header table',
  )
  check(
    'sql page: the horizontal bar sits between the header clip and the row scroller',
    Boolean(headWrapNodes[0]) &&
      Boolean(scrollNodes[0]) &&
      Boolean(barNodes[0]) &&
      collect(headWrapNodes[0], (node) => node === barNodes[0] || node === scrollNodes[0]).length === 0 &&
      collect(barNodes[0], (node) => node === scrollNodes[0] || node === headWrapNodes[0]).length === 0,
  )
  /* The header clip follows the bar sideways (that is what keeps the two tables
     lined up), and the body follows it too; a handler that moved only its own
     port would let the header run ahead of the rows. */
  check(
    'sql page: the bar moves the header clip and the row scroller together',
    /const onBarScroll = [\s\S]{0,700}scroller\.scrollLeft = left[\s\S]{0,200}followHead\(left\)/.test(source) &&
      /const onBodyScroll = [\s\S]{0,500}bar\.scrollLeft = left[\s\S]{0,200}followHead\(left\)/.test(source),
  )
  check(
    'sql page: the header clip reserves exactly the body scrollbar width as its margin',
    /className: 'dbmcp-sql-headwrap'[\s\S]{0,160}gutter \? \{ marginRight: `\$\{gutter\}px` \}/.test(source) &&
      /scroller\.offsetWidth - scroller\.clientWidth/.test(source),
  )
  check(
    'sql page: the header columns are measured from the drawn body cells',
    /table\.querySelector\('tbody > tr'\)/.test(source) &&
      /getBoundingClientRect/.test(source) &&
      /className: 'dbmcp-sql-headtable'[\s\S]{0,220}width: `\$\{totalWidth\}px`/.test(source),
  )
  /* The back-to-top button: a rule that floats it over the corner, and the
     pure rule that decides when it appears. */
  const sqlTopRule = (source.match(/\.dbmcp-sql-top \{([^}]*)\}/) || [])[1] || ''
  check(
    'sql page: the back-to-top button floats over the corner',
    /position: fixed/.test(sqlTopRule) && /right: \d+px/.test(sqlTopRule) && /bottom: \d+px/.test(sqlTopRule) && /z-index: \d+/.test(sqlTopRule),
    sqlTopRule,
  )
  const { sqlTopVisible } = mod.__test
  check(
    'sql page: back to top appears only after scrolling past one screen of rows',
    typeof sqlTopVisible === 'function' &&
      sqlTopVisible(0, 400) === false &&
      sqlTopVisible(400, 400) === false &&
      sqlTopVisible(401, 400) === true &&
      sqlTopVisible(1200, 400) === true &&
      sqlTopVisible('abc', 400) === false &&
      sqlTopVisible(500, 0) === true,
    typeof sqlTopVisible === 'function' ? `${sqlTopVisible(400, 400)}/${sqlTopVisible(401, 400)}` : 'missing',
  )
  check(
    'sql page: the button is drawn only while lifted and scrolls the rows back to the top',
    /lifted\s*\n?\s*\? h\('button', \{ key: 'top', type: 'button', className: 'dbmcp-sql-top', onClick: toTop \}, '↑ ' \+ t\('sql\.toTop'\)\)/.test(source) &&
      /scroller\.scrollTo\(\{ top: 0, behavior: 'smooth' \}\)/.test(source) &&
      /setLifted\(sqlTopVisible\(scroller\.scrollTop, scroller\.clientHeight\)\)/.test(source),
  )
  /* The provenance column is pinned at the left of a wide row and must be
     opaque while the rest slides under it. Sticky is checked on both the body
     cell and the header cell, with the header on top (z-index 3) and the
     background taken from the theme-aware solid recess, not a translucent
     layer token. */
  const pinStickRule = (source.match(/\.dbmcp-sql-table \.dbmcp-sql-pin,\s*\n\s*\.dbmcp-sql-headtable \.dbmcp-sql-pin \{([^}]*)\}/) || [])[1] || ''
  check('sql page: the provenance column sticks to the left edge', /position: sticky/.test(pinStickRule) && /left: 0/.test(pinStickRule), pinStickRule)
  const pinBodyRule = (source.match(/\.dbmcp-sql-table \.dbmcp-sql-pin \{([^}]*)\}/) || [])[1] || ''
  check(
    'sql page: the pinned cell is opaque under a translucent theme',
    /background: var\(--dbmcp-recess, var\(--dsw-alias-bg-base\)\)/.test(pinBodyRule) && !/bg-layer-1/.test(pinBodyRule),
    pinBodyRule,
  )
  const pinHeadRule = (source.match(/\.dbmcp-sql-headtable th\.dbmcp-sql-pin \{([^}]*)\}/) || [])[1] || ''
  check(
    'sql page: the pinned header cell sits above the scrolling cells',
    /z-index: 3/.test(pinHeadRule) && /background: var\(--dbmcp-recess, var\(--dsw-alias-bg-base\)\)/.test(pinHeadRule),
    pinHeadRule,
  )

  /* Sorting and filtering are the browser's job: the rows are already here, and
     asking the server again for a different order of the same 300 rows would be
     a query for a view. The two helpers are pure, so the rules can be pinned
     without a database. */
  const { sqlCompare, sqlVisible } = mod.__test
  if (typeof sqlCompare !== 'function' || typeof sqlVisible !== 'function') {
    check('sql page: the sort and filter rules are testable', false, 'sqlCompare/sqlVisible missing')
  } else {
    /* Numeric fixture chosen so that text order and numeric order disagree:
       as text the order is 10, 100, 2, 9 — every assertion below is a
       numeric answer, and would flip to the text answer if the numeric
       branch were removed. */
    const nums = [10, 9, null, 100, 2]
    const ascNums = [0, 1, 2, 3, 4].sort((a, b) => sqlCompare(nums[a], nums[b], false)).map((at) => nums[at])
    const descNums = [0, 1, 2, 3, 4].sort((a, b) => sqlCompare(nums[a], nums[b], true)).map((at) => nums[at])
    /* NULL is not the smallest value, it is the absence of one: it stays last
       either way, which is the rule the server's `_order_key` already uses. */
    check('sql page: a numeric column sorts ascending with NULL last', JSON.stringify(ascNums) === '[2,9,10,100,null]', JSON.stringify(ascNums))
    check('sql page: a numeric column sorts descending with NULL last', JSON.stringify(descNums) === '[100,10,9,2,null]', JSON.stringify(descNums))
    check('sql page: text sorts as text', sqlCompare('ann', 'bob', false) < 0)
    /* `numeric(12,2)` reaches the panel as a string, so the column the reader
       most wants ordered arrives as TEXT and must still sort as a number. */
    const spelled = ['9', '10', '2']
    const ascSpelled = [0, 1, 2].sort((a, b) => sqlCompare(spelled[a], spelled[b], false)).map((at) => spelled[at])
    check('sql page: a number that arrived as text still sorts as a number', JSON.stringify(ascSpelled) === '["2","9","10"]', JSON.stringify(ascSpelled))
    check('sql page: two spellings of one number compare equal', sqlCompare('1.5', '1.50', false) === 0 && sqlCompare('1.50', '1.5', true) === 0)
    /* The guard, not the greed: these are words that merely look numeric, and
       read as numbers they would order a version column as a quantity. */
    const words = ['0x10', '0x9', 'inf', '1_0', ''].sort((a, b) => sqlCompare(a, b, false))
    check('sql page: text that only looks numeric stays text', JSON.stringify(words) === '["","0x10","0x9","1_0","inf"]', JSON.stringify(words))
    check('sql page: a number beside a word compares as text', sqlCompare('9', 'inf', false) < 0 && sqlCompare('zzz', '9', false) > 0)
    /* One shard spells a column numeric, another spells it text. A total order
       is the only answer that does not throw halfway through a sort. */
    let mixedOkay = true
    try {
      ;[1, 'a', null, true].sort((one, other) => sqlCompare(one, other, false))
    } catch (error) {
      mixedOkay = false
    }
    check('sql page: mixed types do not throw the sort', mixedOkay)

    const filterColumns = ['id', 'qty']
    const filterRows = [
      [1, 40],
      [2, 10],
      [3, 10],
      [4, null],
    ]
    const none = sqlVisible(filterColumns, filterRows, null, '', { key: '', descending: false })
    check('sql page: no sort and no filter keeps the stacked order', JSON.stringify(none.order) === '[0,1,2,3]' && none.shown === 4, JSON.stringify(none))
    const byQty = sqlVisible(filterColumns, filterRows, null, '', { key: 'c:qty', descending: false })
    /* 10, 10, 40, NULL — the two 10s keep the order they were stacked in, so the
       sort is stable and a tie never looks like a lost row. */
    check('sql page: a header sort reorders without a query', JSON.stringify(byQty.order) === '[1,2,0,3]' && byQty.shown === 4, JSON.stringify(byQty))
    const filtered = sqlVisible(filterColumns, filterRows, null, '4', { key: '', descending: false })
    /* `40` matches `4` as a substring and so does the id `4`; `NULL` does not,
       and neither does a `10`. One needle reads every column, so this is two
       rows where a per-column box on `qty` alone would have found one. */
    check('sql page: a filter matches the printed cell text, in any column', JSON.stringify(filtered.order) === '[0,3]' && filtered.shown === 2, JSON.stringify(filtered))
    /* `0` is in the middle of `40`, not at its start: a filter that only looked
       at the beginning of the cell would show nothing here. */
    const inside = sqlVisible(filterColumns, filterRows, null, '0', { key: '', descending: false })
    check('sql page: a filter matches inside a cell, not just at its start', JSON.stringify(inside.order) === '[0,1,2]' && inside.shown === 3, JSON.stringify(inside))
    const emptied = sqlVisible(filterColumns, filterRows, null, 'zzz', { key: '', descending: false })
    check('sql page: a filter that matches nothing shows nothing', emptied.order.length === 0 && emptied.shown === 0, JSON.stringify(emptied))
    const bothAtOnce = sqlVisible(filterColumns, filterRows, null, '1', { key: 'c:qty', descending: false })
    /* `id` 1, 2 and 3 all match `1`, directly or through the `10` beside them;
       the filter leaves those three and the sort then orders them by `qty`. */
    check('sql page: filter applies before sort', JSON.stringify(bothAtOnce.order) === '[1,2,0]' && bothAtOnce.shown === 3, JSON.stringify(bothAtOnce))
    const bySource = sqlVisible(filterColumns, [[1, 5], [2, 6], [3, 7]], ['b', 'a', 'b'], '', { key: 'source', descending: false })
    check('sql page: the provenance column sorts by source id', JSON.stringify(bySource.order) === '[1,0,2]', JSON.stringify(bySource))
    /* A filter is a reader looking for a row, not a case-matching exercise: the
       shard named in lower case has to be found by an upper-case search. The
       provenance column is a column here too, so `shard-b` narrows to one row. */
    const shouty = sqlVisible(filterColumns, [[1, 5], [2, 6]], ['shard-a', 'shard-b'], 'SHARD-B', { key: '', descending: false })
    check('sql page: a filter ignores case', JSON.stringify(shouty.order) === '[1]' && shouty.shown === 1, JSON.stringify(shouty))
    /* A needle of blanks is no needle: the page must not hide every row because
       a reader left a space in the box. */
    const blanks = sqlVisible(filterColumns, filterRows, null, '   ', { key: '', descending: false })
    check('sql page: a filter of blanks narrows nothing', blanks.shown === 4, JSON.stringify(blanks))
  }

  /* The judgement a completion is made of, as pure functions: which word the
     caret is in, which tables the statement names, and which of those the
     on-disk catalog actually knows. The dropdown and the fetch come later —
     these are the rules the rest of the feature stands on. */
  const { sqlWordAt, sqlScope, sqlResolvable, sqlBareTable, sqlTableOwner } = mod.__test

  check(
    'sql completion: the word is the prefix being typed',
    JSON.stringify(sqlWordAt('select * from stock_mo', 22)) ===
      JSON.stringify({ word: 'stock_mo', start: 14, end: 22, qualifier: '' }),
    JSON.stringify(sqlWordAt('select * from stock_mo', 22)),
  )
  check(
    'sql completion: a caret inside a word still replaces the whole word',
    sqlWordAt('select sel from t', 10).word === 'sel' && sqlWordAt('select sel from t', 10).end === 10,
    JSON.stringify(sqlWordAt('select sel from t', 10)),
  )
  /* The caret really is inside `sel` here (after the `s`): `word` is the
     prefix before it, and `end` runs on past the caret to the end of the word.
     Without the forward scan this would still read `end === 8` and accept the
     completion over half a word. */
  check(
    'sql completion: a caret in the middle of a word reports the whole word as its end',
    JSON.stringify(sqlWordAt('select sel from t', 8)) ===
      JSON.stringify({ word: 's', start: 7, end: 10, qualifier: '' }),
    JSON.stringify(sqlWordAt('select sel from t', 8)),
  )
  check(
    'sql completion: an alias dot is reported as the qualifier',
    JSON.stringify(sqlWordAt('from stock_move sm where sm.id', 30)) ===
      JSON.stringify({ word: 'id', start: 28, end: 30, qualifier: 'sm' }),
    JSON.stringify(sqlWordAt('from stock_move sm where sm.id', 30)),
  )
  check(
    'sql completion: a dot with nothing after it is an empty word',
    sqlWordAt('from stock_move sm where sm.', 28).word === '' &&
      sqlWordAt('from stock_move sm where sm.', 28).start === 28 &&
      sqlWordAt('from stock_move sm where sm.', 28).qualifier === 'sm',
    JSON.stringify(sqlWordAt('from stock_move sm where sm.', 28)),
  )
  /* A table whose name is a reserved word is written `"order"` and its alias
     `"o"`. Offering customer's columns on `"order".` would splice two tables
     together, so the qualifier has to survive the quotes. */
  check(
    'sql completion: a quoted qualifier is that table',
    JSON.stringify(sqlWordAt('select * from "order" o where "order".', 38)) ===
      JSON.stringify({ word: '', start: 38, end: 38, qualifier: 'order' }) &&
      JSON.stringify(sqlWordAt('select * from "order" o where "order".c', 39)) ===
        JSON.stringify({ word: 'c', start: 38, end: 39, qualifier: 'order' }),
    JSON.stringify(sqlWordAt('select * from "order" o where "order".', 38)) +
      ' / ' +
      JSON.stringify(sqlWordAt('select * from "order" o where "order".c', 39)),
  )
  check(
    'sql completion: a quoted qualifier keeps the dot replacement range after it',
    sqlWordAt('select * from "order" o where "order".', 38).start === 38 &&
      sqlWordAt('select * from "order" o where "order".c', 39).start === 38,
    JSON.stringify(sqlWordAt('select * from "order" o where "order".c', 39)),
  )
  check(
    'sql completion: a quoted alias is read as one',
    JSON.stringify(sqlScope('select * from "order" "o" join customer c on 1 = 1')) ===
      JSON.stringify([
        { name: 'order', alias: 'o' },
        { name: 'customer', alias: 'c' },
      ]),
    JSON.stringify(sqlScope('select * from "order" "o" join customer c on 1 = 1')),
  )

  check(
    'sql completion: from and join both open a table',
    JSON.stringify(sqlScope('select * from a join b on a.id = b.id')) ===
      JSON.stringify([
        { name: 'a', alias: '' },
        { name: 'b', alias: '' },
      ]),
    JSON.stringify(sqlScope('select * from a join b on a.id = b.id')),
  )
  check(
    'sql completion: an alias is read, and a keyword is not one',
    JSON.stringify(sqlScope('select * from stock_move sm join other o on 1 = 1')) ===
      JSON.stringify([
        { name: 'stock_move', alias: 'sm' },
        { name: 'other', alias: 'o' },
      ]),
    JSON.stringify(sqlScope('select * from stock_move sm join other o on 1 = 1')),
  )
  check(
    'sql completion: `from a join b` does not make join an alias',
    sqlScope('from a join b').every((entry) => entry.alias === ''),
    JSON.stringify(sqlScope('from a join b')),
  )
  /* A comment and a string are not a table. This is the one way a hand-rolled
     scope scanner lies, and it lies silently: `select 'from customer'` would
     offer customer's columns in a statement that never mentions it. */
  check(
    'sql completion: a table named in a comment or a string is not in scope',
    sqlScope("select 'from customer' as x -- from orders\nfrom real_table").length === 1 &&
      sqlScope("select 'from customer' as x -- from orders\nfrom real_table")[0].name === 'real_table',
    JSON.stringify(sqlScope("select 'from customer' as x -- from orders\nfrom real_table")),
  )
  check(
    'sql completion: a schema-qualified name keeps only the table',
    sqlScope('select * from public.customer').length === 1 &&
      sqlScope('select * from public.customer')[0].name === 'customer',
    JSON.stringify(sqlScope('select * from public.customer')),
  )

  const scopeCatalog = {
    sources: {
      'shard-a': { tables: [{ name: 'stock_move', columns: { id: 'bigint' } }, { name: 'Customer', columns: {} }] },
      'shard-b': { tables: [{ name: 'stock_move', columns: {} }] },
    },
  }
  check(
    'sql completion: a table in two sources names both',
    JSON.stringify(sqlResolvable(sqlScope('from stock_move'), scopeCatalog)) ===
      JSON.stringify([{ name: 'stock_move', alias: '', sources: ['shard-a', 'shard-b'] }]),
    JSON.stringify(sqlResolvable(sqlScope('from stock_move'), scopeCatalog)),
  )
  /* `from stock_` is a half-typed word, not a table. Resolving it would fetch
     columns for a table that does not exist, once per keystroke. */
  check(
    'sql completion: a half-typed name is not a table',
    sqlResolvable(sqlScope('from stock_'), scopeCatalog).length === 0,
    JSON.stringify(sqlResolvable(sqlScope('from stock_'), scopeCatalog)),
  )
  check(
    'sql completion: matching a table name ignores case',
    sqlResolvable(sqlScope('from customer'), scopeCatalog).length === 1,
    JSON.stringify(sqlResolvable(sqlScope('from customer'), scopeCatalog)),
  )
  /* The catalog's own spelling is what the reader sees offered in `from
     customer`, not the lower-case word they typed. */
  check(
    'sql completion: the resolved name keeps the catalog spelling',
    sqlResolvable(sqlScope('from customer'), scopeCatalog)[0].name === 'Customer',
    JSON.stringify(sqlResolvable(sqlScope('from customer'), scopeCatalog)),
  )
  /* A scope is whatever the caller hands over, so a hole in the array must be
     skipped rather than throw out of a function whose contract is "safe for
     any input". */
  let nullEntrySafe = true
  let nullEntryOut = null
  try {
    nullEntryOut = sqlResolvable([null], scopeCatalog)
  } catch (error) {
    nullEntrySafe = false
  }
  check(
    'sql completion: a junk scope entry is skipped, not thrown on',
    nullEntrySafe && Array.isArray(nullEntryOut) && nullEntryOut.length === 0,
    nullEntrySafe ? JSON.stringify(nullEntryOut) : 'threw',
  )
  check(
    'sql completion: no catalog resolves nothing',
    sqlResolvable(sqlScope('from stock_move'), null).length === 0,
    JSON.stringify(sqlResolvable(sqlScope('from stock_move'), null)),
  )
  /* The cache keys a table by schema (`sales.orders`); a statement names the
     bare table. Resolution compares the table part, and a written schema picks
     that schema's table rather than whichever bare match the catalog lists first. */
  check(
    'sql completion: the bare name of a cached table drops its schema',
    sqlBareTable('sales.orders') === 'orders' &&
      sqlBareTable('orders') === 'orders' &&
      sqlTableOwner('sales.orders') === 'sales' &&
      sqlTableOwner('orders') === '' &&
      sqlBareTable(null) === '' &&
      sqlBareTable(undefined) === '',
    JSON.stringify([sqlBareTable('sales.orders'), sqlTableOwner('sales.orders'), sqlBareTable(null)]),
  )
  const schemaCatalog = {
    sources: {
      'shard-a': {
        tables: [
          { name: 'sales.orders', columns: { id: 'bigint' } },
          { name: 'archive.orders', columns: { id: 'bigint' } },
        ],
      },
      'shard-b': { tables: [{ name: 'sales.orders', columns: {} }] },
    },
  }
  check(
    'sql completion: a bare statement resolves a schema-qualified cached table',
    JSON.stringify(sqlResolvable(sqlScope('from orders'), schemaCatalog)) ===
      JSON.stringify([{ name: 'sales.orders', alias: '', sources: ['shard-a', 'shard-b'] }]),
    JSON.stringify(sqlResolvable(sqlScope('from orders'), schemaCatalog)),
  )
  check(
    'sql completion: a written schema resolves to that schema\u2019s table',
    JSON.stringify(sqlResolvable(sqlScope('from archive.orders'), schemaCatalog)) ===
      JSON.stringify([{ name: 'archive.orders', alias: '', sources: ['shard-a'] }]) &&
      JSON.stringify(sqlResolvable(sqlScope('from sales.orders'), schemaCatalog)) ===
        JSON.stringify([{ name: 'sales.orders', alias: '', sources: ['shard-a', 'shard-b'] }]),
    JSON.stringify(sqlResolvable(sqlScope('from archive.orders'), schemaCatalog)) +
      ' / ' +
      JSON.stringify(sqlResolvable(sqlScope('from sales.orders'), schemaCatalog)),
  )
  /* Columns of a resolved schema-qualified table are asked for under the full
     cached name, and an alias dot or the bare table name still finds them. */
  const qualifiedSuggestCatalog = {
    sources: {
      'shard-a': { tables: [{ name: 'sales.orders', columns: { id: 'bigint', total: 'numeric' } }] },
    },
  }
  const qualifiedAlias = mod.__test.sqlSuggest({
    text: 'select * from orders o where o.',
    caret: 'select * from orders o where o.'.length,
    catalog: qualifiedSuggestCatalog,
    columns: {},
  })
  check(
    'sql completion: a bare table name offers the columns of its schema-qualified cache entry',
    qualifiedAlias.items.length === 2 &&
      qualifiedAlias.items.every((item) => item.kind === 'column') &&
      qualifiedAlias.items.some((item) => item.name === 'id' && item.insert === 'id'),
    JSON.stringify(qualifiedAlias.items),
  )
  const qualifiedTyping = mod.__test.sqlSuggest({
    text: 'select * from sal',
    caret: 'select * from sal'.length,
    catalog: qualifiedSuggestCatalog,
    columns: {},
  })
  check(
    'sql completion: a half-typed table offers its schema-qualified spelling',
    qualifiedTyping.items.length === 1 &&
      qualifiedTyping.items[0].kind === 'table' &&
      qualifiedTyping.items[0].name === 'sales.orders' &&
      qualifiedTyping.items[0].insert === 'sales.orders',
    JSON.stringify(qualifiedTyping.items),
  )
  const qualifiedNeeds = mod.__test.sqlSuggest({
    text: 'select * from sales.orders where ',
    caret: 'select * from sales.orders where '.length,
    catalog: {
      sources: { 'shard-a': { tables: [{ name: 'sales.orders', columns: {} }] } },
    },
    columns: {},
  })
  check(
    'sql completion: a qualified table asks for columns under its cached name',
    qualifiedNeeds.needs.length === 1 &&
      qualifiedNeeds.needs[0].source === 'shard-a' &&
      qualifiedNeeds.needs[0].table === 'sales.orders',
    JSON.stringify(qualifiedNeeds.needs),
  )

  /* What the dropdown offers: the word at the caret ranked against tables,
     columns and keywords, and the tables whose columns are still missing named
     as `needs` so the page — the only thing here allowed to fetch — knows what
     to ask for. All of it pure, so every branch is checkable without a browser. */
  const { sqlRank, sqlSuggest } = mod.__test

  check('sql completion: a prefix outranks a substring', sqlRank('st', 'stock_move') === 0 && sqlRank('ock', 'stock_move') === 1)
  check('sql completion: no hit is null', sqlRank('zzz', 'stock_move') === null)
  check('sql completion: matching ignores case', sqlRank('ST', 'stock_move') === 0 && sqlRank('st', 'STOCK_MOVE') === 0)

  const suggestCatalog = {
    sources: {
      'shard-a': { tables: [{ name: 'stock_move', columns: { id: 'bigint', sku: 'text' } }, { name: 'customer', columns: {} }] },
      'shard-b': { tables: [{ name: 'stock_move', columns: {} }] },
    },
  }
  /* A half-typed table name offers the table and nothing else, and asks for no
     columns at all: the word is not a table yet. */
  const typing = sqlSuggest({ text: 'select * from stock_', caret: 20, catalog: suggestCatalog, columns: {} })
  check(
    'sql completion: a half-typed name offers the table',
    typing.items.length === 1 && typing.items[0].kind === 'table' && typing.items[0].name === 'stock_move',
    JSON.stringify(typing.items),
  )
  check(
    'sql completion: a half-typed name asks for no columns',
    typing.needs.length === 0,
    JSON.stringify(typing.needs),
  )
  check(
    'sql completion: a table says which sources hold it',
    typing.items[0].detail === 'shard-a, shard-b',
    typing.items[0].detail,
  )
  /* The column case the whole feature exists for. `sm.` narrows to one table, and
     the answer replaces only what follows the dot. */
  const dotted = sqlSuggest({
    text: 'select * from stock_move sm where sm.',
    caret: 37,
    catalog: suggestCatalog,
    columns: {},
  })
  check(
    'sql completion: an alias dot offers that table\u2019s columns',
    dotted.items.length === 2 && dotted.items.every((item) => item.kind === 'column'),
    JSON.stringify(dotted.items.map((item) => item.name)),
  )
  check(
    'sql completion: a column after a dot inserts without the alias',
    dotted.items.every((item) => item.insert === item.name && item.start === 37 && item.end === 37),
    JSON.stringify(dotted.items.map((item) => item.insert)),
  )
  check(
    'sql completion: a column carries its type',
    dotted.items.some((item) => item.name === 'id' && item.detail === 'bigint'),
    JSON.stringify(dotted.items.map((item) => `${item.name}:${item.detail}`)),
  )
  const bare = sqlSuggest({ text: 'select * from stock_move where ', caret: 31, catalog: suggestCatalog, columns: {} })
  check(
    'sql completion: a bare column of an unaliased table is written as its own name',
    bare.items.some((item) => item.kind === 'column' && item.name === 'id' && item.insert === 'id'),
    JSON.stringify(bare.items.map((item) => item.insert)),
  )
  /* An aliased table in scope writes its columns as `alias.name`. The caret is
     the fixture's own length rather than a number repeated beside it: a caret
     written as a literal drifts silently the moment the fixture is edited, and
     a check that compares the literal back to the string proves nothing. */
  const aliasedText = 'select * from stock_move sm where '
  const aliased = sqlSuggest({
    text: aliasedText,
    caret: aliasedText.length,
    catalog: suggestCatalog,
    columns: {},
  })
  check(
    'sql completion: a bare column of an aliased table is qualified by the alias',
    aliased.items.some((item) => item.kind === 'column' && item.name === 'id' && item.insert === 'sm.id'),
    JSON.stringify(aliased.items.map((item) => item.insert)),
  )
  check(
    'sql completion: after a table, keywords come too',
    bare.items.some((item) => item.kind === 'keyword'),
    JSON.stringify(bare.items.map((item) => item.kind)),
  )
  check(
    'sql completion: after a table, no table names are offered',
    !bare.items.some((item) => item.kind === 'table'),
    JSON.stringify(bare.items.map((item) => item.kind)),
  )
  /* A table whose columns are on disk needs no request; one whose columns are
     nowhere is requested exactly once, and says so while it waits. */
  const cold = sqlSuggest({ text: 'select * from customer where ', caret: 29, catalog: suggestCatalog, columns: {} })
  check(
    'sql completion: a table with no columns is asked for',
    cold.needs.length === 1 && cold.needs[0].source === 'shard-a' && cold.needs[0].table === 'customer',
    JSON.stringify(cold.needs),
  )
  const waiting = sqlSuggest({
    text: 'select * from customer where ',
    caret: 29,
    catalog: suggestCatalog,
    columns: { 'shard-a\u0000customer': { loading: true } },
  })
  check(
    'sql completion: a table being read is not asked for twice',
    waiting.needs.length === 0,
    JSON.stringify(waiting.needs),
  )
  check(
    'sql completion: a table being read says it is being read',
    waiting.notes.length === 1 && waiting.notes[0].kind === 'loading' && waiting.notes[0].table === 'customer',
    JSON.stringify(waiting.notes),
  )
  const broken = sqlSuggest({
    text: 'select * from customer where ',
    caret: 29,
    catalog: suggestCatalog,
    columns: { 'shard-a\u0000customer': { error: 'connection refused' } },
  })
  check(
    'sql completion: a failed read is a note, not silence',
    broken.notes.length === 1 && broken.notes[0].kind === 'error' && broken.notes[0].source === 'shard-a',
    JSON.stringify(broken.notes),
  )
  check('sql completion: a failed read is not retried on its own', broken.needs.length === 0, JSON.stringify(broken.needs))
  /* The server's sentence is carried out with the note, because the note's own
     wording names a table and the reason is what the reader acts on: "no such
     table" and "permission denied" are the same empty column list. */
  check(
    'sql completion: a failed read carries the reason the server gave',
    broken.notes[0].detail === 'connection refused',
    JSON.stringify(broken.notes),
  )
  /* Nothing typed, nothing in scope: the reader gets the vocabulary. */
  const empty = sqlSuggest({ text: '', caret: 0, catalog: suggestCatalog, columns: {} })
  check('sql completion: an empty box stays shut', empty.open === false, JSON.stringify(empty.items))
  const forced = sqlSuggest({ text: '', caret: 0, catalog: suggestCatalog, columns: {}, forced: true })
  check(
    'sql completion: Ctrl+Space opens it on an empty box',
    forced.open === true && forced.items.some((item) => item.kind === 'keyword') && forced.items.some((item) => item.kind === 'table'),
    JSON.stringify(forced.items.map((item) => item.kind)),
  )
  check(
    'sql completion: an open list after a table is never negative or over the cap',
    (() => {
      const open = sqlSuggest({ text: 'select * from stock_move where i', caret: 32, catalog: suggestCatalog, columns: {}, forced: true })
      return open.items.length >= 1 && open.items.length <= 12
    })(),
  )
  /* `<= 12` is satisfied by a cap of four, and by a fixture that matches
     nothing at all. A catalogue wide enough to overflow says the cap is exactly
     twelve — the number the list can draw without scrolling past the box. */
  {
    const wide = { sources: { 'shard-a': { tables: [] } } }
    for (let at = 1; at <= 40; at += 1) wide.sources['shard-a'].tables.push({ name: `t${String(at).padStart(2, '0')}`, columns: {} })
    const crowded = sqlSuggest({ text: 'select * from t', caret: 14, catalog: wide, columns: {}, forced: true })
    check(
      'sql completion: forty matches come back as exactly twelve',
      crowded.items.length === 12 && crowded.items.every((item) => /^t\d\d$/.test(item.name)),
      `${crowded.items.length}: ${crowded.items.map((item) => item.name).join(',')}`,
    )
  }
  /* The keyword list is exercised where it is used — `where` typed as `wh`
     below, `select` at the start of a box — instead of counting its entries. A
     count of a fixture constant is satisfied by construction and can never fail
     for a behaviour change. */
  /* A dot asks for a column, so a dot whose table the catalog has never heard of
     must ask for nothing at all. Falling through to the table list would offer
     `stock_move` after `x.` and insert `x.stock_move` where a column belongs.
     An empty scope is not rare: a cold catalog, a CTE alias and a
     schema-qualified alias all produce one. */
  const unresolvedText = 'select * from nothing_here x where x.'
  const unresolved = sqlSuggest({
    text: unresolvedText,
    caret: unresolvedText.length,
    catalog: suggestCatalog,
    columns: {},
  })
  check(
    'sql completion: a dot on an unknown table offers nothing',
    unresolved.items.length === 0 && unresolved.open === false,
    JSON.stringify({ items: unresolved.items.map((item) => item.kind + ':' + item.name), open: unresolved.open }),
  )
  /* The same rule while a table IS in scope: a mistyped or foreign alias after
     a dot must still offer nothing, instead of falling through to the whole
     scope's columns (`x.` is not `stock_move`). */
  {
    const wrongAliasText = 'select * from stock_move where x.'
    const wrongAlias = sqlSuggest({
      text: wrongAliasText,
      caret: wrongAliasText.length,
      catalog: suggestCatalog,
      columns: {},
    })
    check(
      'sql completion: a dot on an alias that names no table in scope offers nothing',
      wrongAlias.items.length === 0,
      JSON.stringify(wrongAlias.items.map((item) => item.kind + ':' + item.name)),
    )
  }
  /* Columns the catalog already holds on disk keep working when a refresh of
     the same table failed: the failure is worth no red line while the list is
     there, and the columns remain offered. */
  {
    const diskWinsText = 'select * from stock_move sm where sm.'
    const diskWins = sqlSuggest({
      text: diskWinsText,
      caret: diskWinsText.length,
      catalog: suggestCatalog,
      columns: { 'shard-a\u0000stock_move': { error: 'boom' } },
    })
    check(
      'sql completion: a failed refresh keeps the columns the catalog already held',
      diskWins.items.some((item) => item.kind === 'column' && item.name === 'id') &&
        !diskWins.notes.some((note) => note.kind === 'error'),
      JSON.stringify({ items: diskWins.items.map((item) => item.name), notes: diskWins.notes }),
    )
  }
  /* ...but silence is only right when the catalogue was read. A source whose
     catalogue was never read explains why the alias resolves to nothing, and
     that is a different answer from "you typed the wrong alias": the reader can
     act on the first (tick the source, retry the read) and not on the second. */
  const coldDot = sqlSuggest({
    text: unresolvedText,
    caret: 37,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a dot on an unknown table names a cold catalogue',
    coldDot.items.length === 0 && coldDot.notes.some((note) => note.kind === 'cold' && note.source === 'shard-a'),
    JSON.stringify(coldDot.notes),
  )
  check(
    'sql completion: a cold catalogue after a dot still opens the list',
    coldDot.open === true,
    String(coldDot.open),
  )
  /* The same note on the other branch: with no qualifier there is no table to
     read, so the only thing that can explain a list built from nothing is a
     source whose catalogue was never read. Dropping that line left every check
     green, because the unresolved-qualifier case above exercises the other
     branch of the same `if`. */
  const coldTables = sqlSuggest({
    text: 'select * from ',
    caret: 14,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a cold catalogue with no qualifier is named too',
    coldTables.notes.some((note) => note.kind === 'cold' && note.source === 'shard-a'),
    JSON.stringify(coldTables.notes),
  )
  /* A cold catalogue is read by the page on its own now, so the list has two
     cold-side states: one that says a read is in flight, and one that carries
     the reason it failed. Both branches of `sqlSuggest` — the bare trailing
     word and the unresolved qualifier after a dot — have to carry them. */
  const fillingDot = sqlSuggest({
    text: unresolvedText,
    caret: 37,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, filling: true, truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a source being filled says so after a dot',
    fillingDot.notes.some((note) => note.kind === 'filling' && note.source === 'shard-a') &&
      !fillingDot.notes.some((note) => note.kind === 'cold'),
    JSON.stringify(fillingDot.notes),
  )
  const fillingTables = sqlSuggest({
    text: 'select * from ',
    caret: 14,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, filling: true, truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a source being filled says so with no qualifier too',
    fillingTables.notes.some((note) => note.kind === 'filling' && note.source === 'shard-a'),
    JSON.stringify(fillingTables.notes),
  )
  const failedCold = sqlSuggest({
    text: 'select * from ',
    caret: 14,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, error: 'connection timed out', truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a failed fill is a cold note carrying the reason',
    failedCold.notes.some((note) => note.kind === 'cold' && note.source === 'shard-a' && note.detail === 'connection timed out'),
    JSON.stringify(failedCold.notes),
  )
  const failedColdDot = sqlSuggest({
    text: unresolvedText,
    caret: 37,
    catalog: { sources: { 'shard-a': { tables: [], missing: true, error: 'timeout', truncated: false } } },
    columns: {},
  })
  check(
    'sql completion: a failed fill after a dot carries the reason too',
    failedColdDot.notes.some((note) => note.kind === 'cold' && note.detail === 'timeout'),
    JSON.stringify(failedColdDot.notes),
  )
  /* `<= 12` alone passes even when nothing matches, so matching needs content
     assertions: a needle that hits one column, and a word that cannot match. */
  const matching = sqlSuggest({ text: 'select * from stock_move where i', caret: 32, catalog: suggestCatalog, columns: {} })
  check(
    'sql completion: the needle picks the column it matches',
    matching.items.some((item) => item.kind === 'column' && item.name === 'id'),
    JSON.stringify(matching.items.map((item) => item.kind + ':' + item.name)),
  )
  check(
    'sql completion: a word that does not match is not offered',
    !matching.items.some((item) => item.name === 'desc'),
    JSON.stringify(matching.items.map((item) => item.name)),
  )
  /* The two checks above are not enough on their own: with `sqlRank` forced to
     return 0 for everything, `id` still sorts first (rank 0, column kind) and
     `desc` still falls outside the cap, so both would pass on a rank that never
     rejects anything. `sku` is the discriminator — the needle `i` is not in it,
     so a working rank drops it, and a broken one keeps it. */
  check(
    'sql completion: a column the needle misses is dropped, not merely outranked',
    !matching.items.some((item) => item.kind === 'column' && item.name === 'sku'),
    JSON.stringify(matching.items.map((item) => item.kind + ':' + item.name)),
  )
  /* The keyword branch on its own: `wh` matches `where` by prefix and nothing
     else, and a table name is not a thing that follows a table. */
  const keywordText = 'select * from stock_move wh'
  const keywordHit = sqlSuggest({
    text: keywordText,
    caret: keywordText.length,
    catalog: suggestCatalog,
    columns: {},
  })
  check(
    'sql completion: a typed word offers the keyword it starts',
    keywordHit.items.some((item) => item.kind === 'keyword' && item.name === 'where'),
    JSON.stringify(keywordHit.items.map((item) => item.kind + ':' + item.name)),
  )
  check(
    'sql completion: a typed word after a table offers no table names',
    !keywordHit.items.some((item) => item.kind === 'table'),
    JSON.stringify(keywordHit.items.map((item) => item.kind + ':' + item.name)),
  )

  const sortTree = render('sql page sorted', () =>
    SqlPanel({
      t,
      sources: shards,
      ticked: ['shard-a', 'shard-b'],
      result: {
        ok: true,
        sql: 'select id, qty from customer',
        changed: false,
        partial: false,
        sources: [
          { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: ['id', 'qty'], rows: [[1, 40], [2, 10]], rowCount: 2, truncated: false, elapsedMs: 4 },
          { datasource: { id: 'shard-b', name: 'B', kind: 'gauss' }, ok: true, columns: ['id', 'qty'], rows: [[1, 5]], rowCount: 1, truncated: false, elapsedMs: 5 },
        ],
        failed: [],
        /* No `rowSources` here on purpose: this task's table is the two real
           columns, and the provenance column arrives in Task 5 — whose test is
           the one that counts three headers. */
        merged: { columns: ['id', 'qty'], rows: [[1, 40], [2, 10], [1, 5]], rowCount: 3, stackedTotal: 3, truncated: false, partial: false, order: [] },
        mergeSkipped: null,
        elapsedMs: 9,
      },
      sort: { key: 'c:qty', descending: false },
    }),
  )
  if (sortTree) {
    const heads = collect(sortTree, (node) => node.type === 'th')
    const markedHead = heads.filter((node) => node.props['aria-sort'] === 'ascending')
    check('sql page: the sorted header says so to a screen reader', markedHead.length === 1, `${markedHead.length} of ${heads.length}`)
    check('sql page: every header can be clicked', heads.length === 2 && heads.every((node) => typeof node.props.onClick === 'function'), `${heads.length}`)
    /* A mouse is not the only way to press a header: the cell takes focus, says
       it is a button, and answers Enter and Space. Removing the keyboard path
       leaves a sort that half the readers cannot reach. */
    check(
      'sql page: every header can be reached by keyboard',
      heads.length === 2 &&
        heads.every(
          (node) =>
            Number(node.props.tabIndex) === 0 &&
            node.props.role === 'button' &&
            typeof node.props.onKeyDown === 'function',
        ),
      heads.map((node) => `${node.props.tabIndex}/${node.props.role}`).join(' '),
    )
    /* One box for the whole table, drawn once and not inside a header. A box
       under every header was the first shape of this: it stretched each column
       to a third of the card to hold an empty field, which is what a reader
       described as "the header looks odd". The count and the position are both
       asserted, because a box moved back into the headers would keep the count. */
    const filterBoxes = collect(sortTree, (node) => node.type === 'input' && String(node.props.className || '').includes('dbmcp-sql-filter'))
    check('sql page: the table has one filter box, not one per column', filterBoxes.length === 1, `got ${filterBoxes.length}`)
    /* Inside the table itself, and outside its header row: the page's own fields
       (source ticks, the row cap) are not this table's business, so the count is
       taken over the wrapper the table is drawn in. */
    const tableWrap = collect(sortTree, (node) => node.type === 'div' && String(node.props.className || '') === 'dbmcp-sql-tablewrap')[0]
    check(
      'sql page: no header carries a field of its own',
      Boolean(tableWrap) &&
        heads.every((node) => collect(node, (child) => child.type === 'input').length === 0) &&
        collect(tableWrap, (child) => child.type === 'input').length === 1,
      `${heads.map((node) => collect(node, (child) => child.type === 'input').length).join(' ')} / ${tableWrap ? collect(tableWrap, (child) => child.type === 'input').length : 'no wrapper'}`,
    )
    /* The first row drawn is the one with the smallest `qty` (`1|5`), not the
       one stacked first (`1|40`) — so this fails if the body is still drawn in
       the order the rows arrived. */
    const firstRowCells = collect(sortTree, (node) => node.type === 'td').slice(0, 2)
    const drawn = firstRowCells.map((cell) => String((cell.children || []).join(''))).join('|')
    check('sql page: the table is drawn in the sorted order', drawn === '1|5', drawn)
    /* Ascending is the arrow the reader sees before they press anything, and it
       is the one a lost branch is least likely to be noticed missing. */
    const upArrows = collect(sortTree, (node) => node.props.className === 'dbmcp-sql-arrow')
    check(
      'sql page: the ascending arrow points up',
      upArrows.length === 1 && String((upArrows[0].children || [])[0] || '') === '▲',
      `${upArrows.length}:${String((upArrows[0] || { children: [] }).children || [])}`,
    )
  }
  check(
    'sql page: a filtered table says how much of it is showing',
    (() => {
      const tree = sqlPaint('filtered', {
        t: (key) => ({ 'sql.filtered': '{shown} / {total} row(s)' })[key] || key,
        sources: shards,
        result: {
          ok: true, changed: false, partial: false,
          sources: [
            { datasource: { id: 'shard-a', name: 'A' }, ok: true, columns: ['id'], rows: [[1], [2]], rowCount: 2, truncated: false, elapsedMs: 1 },
          ],
          failed: [],
          merged: { columns: ['id'], rowSources: ['shard-a', 'shard-a'], rows: [[1], [2]], rowCount: 2, stackedTotal: 2, truncated: false, partial: false, order: [] },
          mergeSkipped: null, elapsedMs: 1,
        },
        filter: '2',
      })
      return texts(tree).some((line) => line.includes('1 / 2'))
    })(),
    'no shown/total line',
  )

  /* A sort or a filter belongs to the answer it was typed against: the next run
     brings new rows and new columns. The assertion reads the VALUES the setter
     stores, not merely the names it calls: a setter wired to a no-op keeps the
     names and still loses the reset. */
  check(
    'sql page: a new answer clears the sort and the filter',
    (() => {
      const setter = source.slice(source.indexOf('const setSqlResult'), source.indexOf('const [sqlBusy'))
      return (
        /setSqlSort\(\{\s*key:\s*'',\s*descending:\s*false\s*\}\)/.test(setter) && /setSqlFilter\(''\)/.test(setter)
      )
    })(),
    'setSqlResult does not reset the view state to its defaults',
  )

  /* One result, drawn under whatever sort the page holds — the fixture the
     cycle and the descending assertions below both render from. */
  const sortableAnswer = {
    ok: true,
    sql: 'select id, qty from customer',
    changed: false,
    partial: false,
    sources: [
      { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: ['id', 'qty'], rows: [[1, 40], [2, 10]], rowCount: 2, truncated: false, elapsedMs: 4 },
      { datasource: { id: 'shard-b', name: 'B', kind: 'gauss' }, ok: true, columns: ['id', 'qty'], rows: [[1, 5]], rowCount: 1, truncated: false, elapsedMs: 5 },
    ],
    failed: [],
    merged: { columns: ['id', 'qty'], rows: [[1, 40], [2, 10], [1, 5]], rowCount: 3, stackedTotal: 3, truncated: false, partial: false, order: [] },
    mergeSkipped: null,
    elapsedMs: 9,
  }
  /* What a click on a header *produces*: render the page under `startSort`,
     press the header labelled `name`, and hand back the sort it asked its owner
     to store. A cycle that never runs is a cycle nothing checks. */
  const clickSort = (name, startSort) => {
    let asked = null
    const tree = sqlPaint(`sort click ${name}`, {
      t,
      sources: shards,
      result: sortableAnswer,
      sort: startSort,
      onSort: (next) => {
        asked = next
      },
    })
    if (!tree) return null
    const head = collect(tree, (node) => node.type === 'th').find(
      (node) => String((node.children || [])[0] || '') === name,
    )
    if (!head || typeof head.props.onClick !== 'function') return null
    head.props.onClick()
    return asked
  }
  const ascClick = clickSort('qty', { key: '', descending: false })
  const descClick = ascClick ? clickSort('qty', ascClick) : null
  const backClick = descClick ? clickSort('qty', descClick) : null
  const otherClick = descClick ? clickSort('id', descClick) : null

  /* The same cycle, pressed with a key instead of a mouse. `pressSort` renders
     and fires `key` on the header, so a handler that checks the wrong key or
     calls nothing at all comes back as a missing answer rather than as a test
     that never ran. */
  const pressSort = (name, key, startSort) => {
    let asked = null
    const tree = sqlPaint(`sort key ${key === ' ' ? 'space' : key} ${name}`, {
      t,
      sources: shards,
      result: sortableAnswer,
      sort: startSort,
      onSort: (next) => {
        asked = next
      },
    })
    if (!tree) return null
    const head = collect(tree, (node) => node.type === 'th').find(
      (node) => String((node.children || [])[0] || '') === name,
    )
    if (!head || typeof head.props.onKeyDown !== 'function') return null
    let prevented = false
    head.props.onKeyDown({ key, preventDefault: () => { prevented = true } })
    return { asked, prevented }
  }
  const enterPress = pressSort('qty', 'Enter', { key: '', descending: false })
  const spacePress = pressSort('qty', ' ', enterPress ? enterPress.asked : null)
  const otherKeyPress = pressSort('qty', 'ArrowDown', { key: '', descending: false })
  check(
    'sql page: Enter on a header sorts it, like a click',
    enterPress && enterPress.asked && enterPress.asked.key === 'c:qty' && enterPress.asked.descending === false,
    JSON.stringify(enterPress),
  )
  check(
    'sql page: Space on a header cycles the sort too',
    spacePress && spacePress.asked && spacePress.asked.key === 'c:qty' && spacePress.asked.descending === true,
    JSON.stringify(spacePress),
  )
  /* The page keeps its own key handling for other keys; a header that swallowed
     an arrow key and prevented its default would trap the reader in the cell. */
  check(
    'sql page: other keys are left alone by a header',
    otherKeyPress && otherKeyPress.asked === null && otherKeyPress.prevented === false,
    JSON.stringify(otherKeyPress),
  )
  /* The plain per-source table passes no `onSort`, and a focusable cell that
     does nothing is worse than a cell that never said it was a button. That
     table is drawn only when there is nothing to merge (`ownRows: !merged`). */
  check(
    'sql page: a table that cannot sort is not focusable',
    (() => {
      const perSource = sqlPaint('per source', {
        t,
        sources: shards,
        ticked: ['shard-a'],
        result: { ...sortableAnswer, merged: null },
      })
      if (!perSource) return false
      const heads = collect(perSource, (node) => node.type === 'th')
      return heads.length > 0 && heads.every((node) => node.props.tabIndex === undefined && node.props.role === undefined)
    })(),
    'a header claims to be a button but cannot sort',
  )

  check(
    'sql page: the first click on a header sorts it ascending',
    ascClick && ascClick.key === 'c:qty' && ascClick.descending === false,
    JSON.stringify(ascClick),
  )
  check(
    'sql page: the second click on the same header turns it around',
    descClick && descClick.key === 'c:qty' && descClick.descending === true,
    JSON.stringify(descClick),
  )
  check(
    'sql page: the third click goes back to the order the rows came in',
    backClick && backClick.key === '' && backClick.descending === false,
    JSON.stringify(backClick),
  )
  check(
    'sql page: clicking a different header starts ascending again',
    otherClick && otherClick.key === 'c:id' && otherClick.descending === false,
    JSON.stringify(otherClick),
  )

  const descendingTree = render('sql page sorted down', () =>
    SqlPanel({ t, sources: shards, result: sortableAnswer, sort: { key: 'c:qty', descending: true } }),
  )
  if (descendingTree) {
    const downHeads = collect(descendingTree, (node) => node.type === 'th')
    const markedDown = downHeads.filter((node) => node.props['aria-sort'] === 'descending')
    /* The header that is not sorted still has to say so: `none` is what tells a
       screen reader the arrow it cannot see is not pointing anywhere. */
    const markedNone = downHeads.filter((node) => node.props['aria-sort'] === 'none')
    check(
      'sql page: the descending header says so, and the other one says none',
      markedDown.length === 1 && markedNone.length === downHeads.length - 1,
      `${markedDown.length} down / ${markedNone.length} none`,
    )
    const downArrows = collect(descendingTree, (node) => node.props.className === 'dbmcp-sql-arrow')
    check(
      'sql page: the descending arrow points down',
      downArrows.length === 1 && String((downArrows[0].children || [])[0] || '') === '▼',
      String(downArrows.length),
    )
    const downCells = collect(descendingTree, (node) => node.type === 'td')
      .slice(0, 2)
      .map((cell) => String((cell.children || []).join('')))
      .join('|')
    check('sql page: the descending table is drawn in that order', downCells === '1|40', downCells)
  }

  /* The merged table's row count and the count of what arrived can disagree:
     the merge cuts rows on the way in. The sentence beside the pill is the only
     thing that says so, so it has to appear when the merge was cut and stay
     silent when it was not. */
  const countT = (key) => ({ 'sql.totalRows': '{n} row(s) in total', 'audit.rows': '{n} row(s)' })[key] || key
  /* `partial` is the merged table's own flag, and `merge_rows` sets it from
     exactly two things: this table was cut at `merge_limit`, or a source that
     answered was itself cut at `max_rows` (`server/aggregate.py`:
     `"partial": truncated or any(item.get("truncated") ...) or ...`). A cut
     table that reported `partial: false` is a combination the server cannot
     produce — a fixture nobody could receive proves nothing about the page — so
     every cut case here carries the `partial` the server would have sent. */
  const cutAnswer = (truncated) => ({
    ok: true,
    changed: false,
    partial: false,
    sources: [
      { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: ['id'], rows: [[1], [2]], rowCount: 2, truncated, elapsedMs: 1 },
    ],
    failed: [],
    merged: { columns: ['id'], rows: [[1], [2]], rowCount: 2, stackedTotal: 700, truncated, partial: truncated, order: [] },
    mergeSkipped: null,
    elapsedMs: 1,
  })
  const cutLines = (cut) => paintTexts('cut merge', { t: countT, sources: shards, result: cutAnswer(cut) })
  check(
    'sql page: a cut merged table says how many rows there were',
    cutLines(true).some((line) => line.includes('700 row(s) in total')),
    cutLines(true).join(' / '),
  )
  /* The state the server really sends for a cut merge, pill and all: the count
     says how much is showing and the pill says it is not the whole answer. A
     page that swapped the two — or dropped one of them — would still pass the
     sentence check above. */
  check(
    'sql page: a cut merge also carries its partial pill',
    cutLines(true).some((line) => line.includes('sql.partial')),
    cutLines(true).join(' / '),
  )
  check(
    'sql page: a whole merged table claims no total it does not have',
    !cutLines(false).some((line) => line.includes('in total')),
  )

  /* Nothing populates `merged.order` any more: the panel has no control that
     asks for one, and the server answers `order: []`. A hint that prints a list
     nothing fills is a line that can only ever be null, so it is gone — and this
     stays red if it comes back, because the reader would get a comma list of
     columns the table is not in fact sorted by. */
  check(
    'sql page: the merged header prints no sort it was not given',
    (() => {
    const tree = sqlPaint('merged with an order', {
      t,
      sources: shards,
      ticked: ['shard-a', 'shard-b'],
      result: {
        ...sortableAnswer,
        merged: { columns: ['id'], rows: [[1]], rowSources: ['shard-a'], rowCount: 1, stackedTotal: 1, truncated: false, partial: false, order: ['zzorder'] },
      },
    })
      return !tree || !texts(tree).join(' ').includes('zzorder')
    })(),
    'the panel printed an order list nothing fills',
  )
  /* The truncation suffix sits in the branch that renders an ok answer only, so
     repeating `entry.ok === true` beside it asks a question already answered. */
  check(
    'sql page: the truncation suffix checks only what is still in doubt',
    (() => {
      const answer = source.slice(source.indexOf('function SqlSourceAnswer'), source.indexOf('function tableCell'))
      const line = (answer.match(/const cut = [^\n]*/) || [''])[0]
      return /entry\.truncated === true/.test(line) && !/entry\.ok/.test(line)
    })(),
    (source.slice(source.indexOf('function SqlSourceAnswer'), source.indexOf('function tableCell')).match(/const cut = [^\n]*/) || [''])[0],
  )

  /* The question the reader asked the page: which row came from which library.
     The provenance column is a real column — it sorts and filters — because
     putting one shard's rows together is its whole use. */
  const mergedTree = render('sql page provenance', () =>
    SqlPanel({
      t,
      sources: shards,
      ticked: ['shard-a', 'shard-b'],
      result: {
        ok: true, sql: 'select id, qty from customer', changed: false, partial: false,
        sources: [
          { datasource: { id: 'shard-a', name: 'A', kind: 'gauss' }, ok: true, columns: ['id', 'qty'], rows: [[1, 40], [2, 10]], rowCount: 2, truncated: false, elapsedMs: 4 },
          { datasource: { id: 'shard-b', name: 'B', kind: 'gauss' }, ok: true, columns: ['id', 'qty'], rows: [[1, 5]], rowCount: 1, truncated: false, elapsedMs: 5 },
        ],
        failed: [],
        merged: {
          columns: ['id', 'qty'],
          rowSources: ['shard-a', 'shard-a', 'shard-b'],
          rows: [[1, 40], [2, 10], [1, 5]],
          rowCount: 3, stackedTotal: 3, truncated: false, partial: false, order: [],
        },
        mergeSkipped: null, elapsedMs: 9,
      },
    }),
  )
  if (mergedTree) {
    const heads = collect(mergedTree, (node) => node.type === 'th')
    check('sql page: the provenance column has a header', heads.length === 3, `got ${heads.length}`)
    check('sql page: the provenance header is named', texts(mergedTree).includes('sql.source'))
    /* The provenance column is a column like the others: it sorts and it filters,
       because "show me only what shard-b said" is the question this column
       exists to answer. A header that drew the label but no handler would leave
       the reader able to see the source and unable to act on it. */
    check(
      'sql page: the provenance header sorts, filters and takes focus like the others',
      heads.length === 3 &&
        heads.every(
          (node) =>
            typeof node.props.onClick === 'function' &&
            typeof node.props.onKeyDown === 'function' &&
            Number(node.props.tabIndex) === 0 &&
            node.props.role === 'button',
        ),
      heads.map((node) => `${node.props.tabIndex}/${node.props.role}/${typeof node.props.onClick}`).join(' '),
    )
    /* The provenance column is filtered by the same one box, and it is read as
       a column: `shard-b` narrows the table to what that shard said. */
    const mergedFilters = collect(
      mergedTree,
      (node) => node.type === 'input' && String(node.props.className || '').includes('dbmcp-sql-filter'),
    )
    check(
      'sql page: the merged table has one filter box for all its columns',
      mergedFilters.length === 1 && heads.length === 3,
      `got ${mergedFilters.length} of ${heads.length} headers`,
    )
    const tags = collect(mergedTree, (node) => /^dbmcp-src-tag /.test(String(node.props.className || '')))
    check('sql page: every merged row carries its source', tags.length === 3, `got ${tags.length}`)
    check(
      'sql page: the source is printed, not only coloured',
      tags.length === 3 && tags.every((node) => /shard-[ab]/.test(texts(node).join(''))),
      tags.map((node) => texts(node).join('')).join('|'),
    )
    const tints = new Set(tags.map((node) => (String(node.props.className).match(/dbmcp-src-([1-5])/) || [])[1]))
    check('sql page: two sources get two tints', tints.size === 2, [...tints].join(','))
    /* The stylesheet region only. `client.js` is header + dict + style + app
       concatenated, and the kind badges further down carry literal hexes
       (`#336791`, `#00a3a3`, …), so a slice to the end of the bundle would fail
       on correct code. The rule is: from the first tint to the first `.dbmcp-`
       selector after the provenance rules — i.e. exactly the five tints and the
       two tag/dot rules, and nothing else. */
    const tintStart = source.indexOf('.dbmcp-src-1')
    const tintEnd = source.indexOf(
      '.dbmcp-',
      source.indexOf('.dbmcp-src-dot') + '.dbmcp-src-dot'.length,
    )
    const tintCss = source.slice(tintStart, tintEnd)
    check(
      'sql page: a tint uses an alias, never a literal colour',
      tintStart > 0 && tintEnd > tintStart && !/#[0-9a-f]{3,6}/i.test(tintCss),
      JSON.stringify(tintCss),
    )
    /* Provenance pinned (part C): the source column is the one that sticks to
       the left edge, so it is the one that carries the pin class — in the
       header and in every row — and no real column does. */
    const pinnedHeads = heads.filter((node) => /\bdbmcp-sql-pin\b/.test(String(node.props.className || '')))
    check(
      'sql page: the provenance header is the pinned one, and only it',
      pinnedHeads.length === 1 && pinnedHeads[0] === heads[0],
      pinnedHeads.map((node) => String(node.props.className || '')).join('|'),
    )
    const pinnedCells = collect(mergedTree, (node) => node.type === 'td' && /\bdbmcp-sql-pin\b/.test(String(node.props.className || '')))
    const allCells = collect(mergedTree, (node) => node.type === 'td')
    check(
      'sql page: each row pins its provenance cell and nothing else',
      pinnedCells.length === 3 && allCells.length === 9,
      `${pinnedCells.length} of ${allCells.length} cells pinned`,
    )
    check(
      'sql page: the pinned cell holds the source that row came from',
      pinnedCells.map((node) => texts(node).join('').trim()).join('|') === 'shard-a|shard-a|shard-b',
      pinnedCells.map((node) => texts(node).join('').trim()).join('|'),
    )
    check(
      'sql page: a single-source table has no pin',
      /const pinned = Boolean\(sourceIds\)/.test(source) &&
        /className: 'dbmcp-sql-own-table', columns, rows \}\)/.test(source),
    )
  }

  /* Five aliases exist and no sixth hue does, so the sixth source wraps. The
     page draws whichever tints this hands back, which means the wrap and the
     "first occurrence wins" rule are only ever proven here: a table cannot show
     that two different ids were given the same colour by accident. */
  const { sqlSourceTints } = mod.__test
  check(
    'sql page: tints wrap at five and a repeat keeps its first colour',
    (() => {
      if (typeof sqlSourceTints !== 'function') return false
      const ids = ['a', 'b', 'a', 'c', 'd', 'e', 'f', 'g']
      const tints = sqlSourceTints({
        sources: ids.map((id) => ({ datasource: { id }, ok: true, columns: [], rows: [] })),
      })
      return JSON.stringify(tints) === JSON.stringify({ a: 1, b: 2, c: 4, d: 5, e: 1, f: 2, g: 3 })
    })(),
    JSON.stringify(
      typeof sqlSourceTints === 'function'
        ? sqlSourceTints({
            sources: ['a', 'b', 'a', 'c', 'd', 'e', 'f', 'g'].map((id) => ({ datasource: { id } })),
          })
        : null,
    ),
  )

  /* Ticked two, answered one: a column of identical ids is noise, and the
     reader can already see the single card above the table. */  const oneSourceMerged = sqlPaint('one source merged', {
    t,
    sources: shards,
    ticked: ['shard-a', 'shard-b'],
    result: {
      ok: true, sql: 'select id from customer', changed: false, partial: true,
      sources: [
        { datasource: { id: 'shard-a', name: 'A' }, ok: true, columns: ['id'], rows: [[1], [2]], rowCount: 2, truncated: false, elapsedMs: 1 },
        { datasource: { id: 'shard-b', name: 'B' }, ok: false, error: { code: 'db_error', message: 'connection refused' } },
      ],
      failed: ['shard-b'],
      merged: { columns: ['id'], rowSources: ['shard-a', 'shard-a'], rows: [[1], [2]], rowCount: 2, stackedTotal: 2, truncated: false, partial: true, order: [] },
      mergeSkipped: null, elapsedMs: 2,
    },
  })
  check(
    'sql page: one contributing source draws no provenance column',
    collect(oneSourceMerged, (node) => node.type === 'th').length === 1,
    String(collect(oneSourceMerged, (node) => node.type === 'th').length),
  )

  /* A result from before this change has no `rowSources`; the page must draw the
     table it did before rather than falling over on a missing array. */
  const oldMerged = sqlPaint('no provenance', {
    t,
    sources: shards,
    result: {
      ok: true, changed: false, partial: false, sources: [], failed: [],
      merged: { columns: ['id'], rows: [[1]], rowCount: 1, truncated: false, partial: false, order: [] },
      mergeSkipped: null, elapsedMs: 1,
    },
  })
  check('sql page: a merged table without provenance still draws', collect(oldMerged, (node) => node.props.className === 'dbmcp-sql-table').length === 1)

  /* A real column named `source` is still a column: the needle reads its values
     like any other cell, not the shard a row came from. */
  const { sqlVisible: visible2 } = mod.__test
  const namedSource = visible2(
    ['id', 'source'],
    [[1, 'ashard'], [2, 'bshard']],
    null,
    'bshard',
    { key: '', descending: false },
  )
  check(
    'sql page: a column literally named source is read like any other column',
    namedSource.shown === 1 && namedSource.order[0] === 1,
    JSON.stringify(namedSource),
  )

  const { SqlSuggest } = mod.__test
  check(
    'sql page: the completion component is exported for testing',
    typeof SqlSuggest === 'function',
    typeof SqlSuggest,
  )
  const suggestItems = [
    { kind: 'column', name: 'id', detail: 'bigint', insert: 'sm.id', start: 30, end: 30 },
    { kind: 'column', name: 'sku', detail: 'text', insert: 'sm.sku', start: 30, end: 30 },
  ]
  const openTree = sqlPaint('suggest open', {
    t,
    sources: shards,
    statement: 'select * from stock_move sm where sm.',
    suggestOpen: true,
    suggestItems,
    suggestIndex: 1,
  })
  check(
    'sql page: an open completion draws every candidate',
    openTree && texts(openTree).includes('id') && texts(openTree).includes('sku'),
    openTree ? texts(openTree).join('|') : 'no tree',
  )
  check(
    'sql page: a candidate shows its type',
    openTree && texts(openTree).includes('bigint'),
    openTree ? texts(openTree).join('|') : 'no tree',
  )
  /* Judged on `aria-selected` rather than the `is-active` class: the class is
     what draws it, but the attribute is what a screen reader reads, and a
     restyle should not be able to break this check. */
  check(
    'sql page: the highlighted candidate is the one marked',
    openTree &&
      collect(openTree, (node) => node.props.role === 'option').filter((node) => node.props['aria-selected'] === true).length === 1 &&
      (collect(openTree, (node) => node.props.role === 'option')[1] || { props: {} }).props['aria-selected'] === true,
    openTree
      ? JSON.stringify(collect(openTree, (node) => node.props.role === 'option').map((node) => node.props['aria-selected']))
      : 'no tree',
  )
  check(
    'sql page: the completion is a listbox for a screen reader',
    openTree && collect(openTree, (node) => node.props.role === 'listbox').length === 1 &&
      collect(openTree, (node) => node.props.role === 'option').length === 2,
  )
  const shutTree = sqlPaint('suggest shut', { t, sources: shards, suggestOpen: false, suggestItems })
  check(
    'sql page: a shut completion draws nothing',
    shutTree &&
      !texts(shutTree).includes('bigint') &&
      collect(shutTree, (node) => /dbmcp-sql-suggest/.test(String(node.props.className || ''))).length === 0,
    shutTree ? texts(shutTree).join('|') : 'no tree',
  )
  /* The three states a candidate list can be missing from. Each is a line of its
     own, and none of them is an empty list: an empty list reads as "there is
     nothing here", which is the one thing these are not. */
  const loadingTree = sqlPaint('suggest loading', {
    t,
    sources: shards,
    statement: 'select * from customer where ',
    suggestOpen: true,
    suggestItems: [],
    suggestNotes: [{ kind: 'loading', source: 'shard-a', table: 'customer' }],
  })
  check(
    'sql page: a table being read says so in the list',
    loadingTree && texts(loadingTree).includes('sql.suggestLoading'),
    loadingTree ? texts(loadingTree).join('|') : 'no tree',
  )
  const errorTree = sqlPaint('suggest error', {
    t,
    sources: shards,
    statement: 'select * from customer where ',
    suggestOpen: true,
    suggestItems: [],
    suggestNotes: [{ kind: 'error', source: 'shard-a', table: 'customer' }],
  })
  check(
    'sql page: a failed read says so, with a retry',
    errorTree && texts(errorTree).includes('sql.suggestError') &&
      collect(errorTree, (node) => node.type === 'button' && texts(node).includes('sql.suggestRetry')).length === 1,
    errorTree ? texts(errorTree).join('|') : 'no tree',
  )
  check(
    'sql page: a status line is not a candidate',
    errorTree && collect(errorTree, (node) => node.props.role === 'option').length === 0,
    errorTree ? String(collect(errorTree, (node) => node.props.role === 'option').length) : 'no tree',
  )
  /* The server's own sentence, when it sent one. "no such table" and
     "permission denied" are the same blank column list and completely different
     next steps, and the note's sentence names only the table — so the detail is
     the part the reader acts on. It is printed as its own span, and a note
     without one must not leave an empty span behind. */
  const whyTree = sqlPaint('suggest error why', {
    t,
    sources: shards,
    statement: 'select * from customer where ',
    suggestOpen: true,
    suggestItems: [],
    suggestNotes: [{ kind: 'error', source: 'shard-a', table: 'customer', detail: 'permission denied for table customer' }],
  })
  check(
    'sql page: a failed read prints the reason the server gave',
    whyTree && texts(whyTree).includes('permission denied for table customer'),
    whyTree ? texts(whyTree).join('|') : 'no tree',
  )
  check(
    'sql page: a note with no reason leaves no empty span',
    errorTree && collect(errorTree, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length === 0,
    errorTree ? String(collect(errorTree, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length) : 'no tree',
  )
  check(
    'sql page: one reason is one span, not one per word',
    whyTree && collect(whyTree, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length === 1,
    whyTree ? String(collect(whyTree, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length) : 'no tree',
  )
  const coldTree = sqlPaint('suggest cold', {
    t,
    sources: shards,
    statement: 'sel',
    suggestOpen: true,
    suggestItems: [{ kind: 'keyword', name: 'select', detail: '', insert: 'select', start: 0, end: 3 }],
    suggestNotes: [{ kind: 'cold', source: 'shard-b', table: '' }],
  })
  check(
    'sql page: a source with no cached table names says so',
    coldTree && texts(coldTree).includes('sql.suggestCold'),
    coldTree ? texts(coldTree).join('|') : 'no tree',
  )
  /* A cold source is the one note whose advice ("open the data sources page
     once") can be acted on inside the box, so the note carries a retry — and it
     retries that source, not the whole catalog. */
  {
    const asked = []
    const retryTree = sqlPaint('suggest cold retry', {
      t,
      sources: shards,
      statement: 'sel',
      suggestOpen: true,
      suggestItems: [{ kind: 'keyword', name: 'select', detail: '', insert: 'select', start: 0, end: 3 }],
      suggestNotes: [{ kind: 'cold', source: 'shard-b', table: '' }],
      onRetrySource: (source) => asked.push(String(source)),
    })
    const retry = retryTree
      ? collect(retryTree, (node) => node.type === 'button' && texts(node).includes('sql.suggestRetry'))[0]
      : null
    check('sql page: a cold source offers a retry', Boolean(retry), retryTree ? texts(retryTree).join('|') : 'no tree')
    if (retry) {
      retry.props.onMouseDown({ preventDefault: () => {} })
      check('sql page: the cold retry names its own source', asked.join(',') === 'shard-b', asked.join(','))
    }
    check(
      'sql page: a cold note is not a candidate either',
      retryTree && collect(retryTree, (node) => node.props.role === 'option').length === 1,
    )
  }
  /* The page fills a cold source itself now, so the cold note is the failure
     path: it carries the reason the read failed when there is one, it never
     tells the reader to go open another page, and the in-flight state is its
     own note without a retry. */
  {
    const whyTree = sqlPaint('suggest cold why', {
      t,
      sources: shards,
      statement: 'sel',
      suggestOpen: true,
      suggestItems: [{ kind: 'keyword', name: 'select', detail: '', insert: 'select', start: 0, end: 3 }],
      suggestNotes: [{ kind: 'cold', source: 'shard-b', table: '', detail: 'connection timed out after 10s' }],
    })
    check(
      'sql page: a failed fill prints the reason the server gave',
      whyTree && texts(whyTree).includes('connection timed out after 10s'),
      whyTree ? texts(whyTree).join('|') : 'no tree',
    )
    check(
      'sql page: a failed fill reason is one span',
      whyTree && collect(whyTree, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length === 1,
      whyTree ? String(collect(whyTree, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length) : 'no tree',
    )
    check(
      'sql page: the cold note no longer points at the Structure view',
      whyTree && !/Structure|结构|Structure view once/.test(texts(whyTree).join('|')),
      whyTree ? texts(whyTree).join('|') : 'no tree',
    )
    const fillingTree = sqlPaint('suggest filling', {
      t,
      sources: shards,
      statement: 'sel',
      suggestOpen: true,
      suggestItems: [{ kind: 'keyword', name: 'select', detail: '', insert: 'select', start: 0, end: 3 }],
      suggestNotes: [{ kind: 'filling', source: 'shard-b', table: '' }],
    })
    check(
      'sql page: a source being filled says so',
      fillingTree && texts(fillingTree).includes('sql.suggestFilling'),
      fillingTree ? texts(fillingTree).join('|') : 'no tree',
    )
    check(
      'sql page: a source being filled offers no retry',
      fillingTree && collect(fillingTree, (node) => node.type === 'button' && texts(node).includes('sql.suggestRetry')).length === 0,
      fillingTree ? texts(fillingTree).join('|') : 'no tree',
    )
    check(
      'sql page: a filling note is not a candidate either',
      fillingTree && collect(fillingTree, (node) => node.props.role === 'option').length === 1,
      fillingTree ? String(collect(fillingTree, (node) => node.props.role === 'option').length) : 'no tree',
    )
    const bareCold = sqlPaint('suggest cold bare', {
      t,
      sources: shards,
      statement: 'sel',
      suggestOpen: true,
      suggestItems: [{ kind: 'keyword', name: 'select', detail: '', insert: 'select', start: 0, end: 3 }],
      suggestNotes: [{ kind: 'cold', source: 'shard-b', table: '' }],
    })
    check(
      'sql page: a cold note with no reason leaves no empty span',
      bareCold && collect(bareCold, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length === 0,
      bareCold ? String(collect(bareCold, (node) => /dbmcp-sql-suggest-why/.test(String(node.props.className || ''))).length) : 'no tree',
    )
  }
  /* The one tree that holds a candidate and a note at once: the note must not
     be an option, or the arrows would step onto a line that cannot be taken. */
  check(
    'sql page: a note beside candidates is still not an option',
    coldTree && collect(coldTree, (node) => node.props.role === 'option').length === 1,
    coldTree ? String(collect(coldTree, (node) => node.props.role === 'option').length) : 'no tree',
  )
  /* The keys. Written as a structural check on the handler the panel installs,
     because the stub React never fires an event: the panel must decide all six
     before it hands anything to the page. */
  const keyed = sqlPaint('suggest keys', { t, sources: shards, suggestOpen: true, suggestItems })
  const boxed = collect(keyed, (node) => node.type === 'textarea')[0] || { props: {} }
  const keySource = String(boxed.props.onKeyDown)
  /* Escape by behaviour: with candidates on screen the panel takes the key and
     dismisses, rather than only mentioning `onDismiss()` somewhere in its
     source. */
  {
    let dismissed = 0
    let prevents = 0
    const escTree = sqlPaint('suggest escape', {
      t,
      sources: shards,
      statement: 'select * from stock_move sm where sm.',
      suggestOpen: true,
      suggestItems,
      suggestIndex: 1,
      onDismiss: () => { dismissed += 1 },
    })
    const escBox = escTree ? collect(escTree, (node) => node.type === 'textarea')[0] : null
    const escPress = escBox && typeof escBox.props.onKeyDown === 'function' ? escBox.props.onKeyDown : null
    if (escPress) escPress({ key: 'Escape', preventDefault: () => { prevents += 1 } })
    check(
      'sql page: Escape closes the completion',
      dismissed === 1 && prevents === 1,
      `dismissed ${dismissed}, prevents ${prevents}`,
    )
  }
  /* The keys by behaviour. A source match cannot hold a branch here: `onAccept(`
     occurs on two branches of another handler and `ctrlKey` on two of this one,
     so a dead branch beside a live one reads as covered. Each key below is
     pressed at the handler and judged by what it did. */
  {
    /* Two candidates, one press each off a separately drawn tree: the stub's
       setter never repaints, so pressing twice on one tree would read the same
       index both times and call a wrap a wrap when it was a step. Down from the
       last goes to the first, up from the first goes to the last. */
    const arrowStep = (from, key) => {
      let stepped = null
      let prevents = 0
      const tree = sqlPaint('suggest arrows ' + from + key, {
        t,
        sources: shards,
        statement: 'select * from stock_move sm where sm.',
        suggestOpen: true,
        suggestItems,
        suggestIndex: from,
        onSuggestIndex: (at) => { stepped = at },
      })
      const box = tree ? collect(tree, (node) => node.type === 'textarea')[0] : null
      const down = box && typeof box.props.onKeyDown === 'function' ? box.props.onKeyDown : null
      if (down) down({ key, preventDefault: () => { prevents += 1 } })
      return { stepped, prevents }
    }
    const down = arrowStep(1, 'ArrowDown')
    const up = arrowStep(0, 'ArrowUp')
    check(
      'sql page: the arrows move the highlight and wrap at both ends',
      down.stepped === 0 && down.prevents === 1 && up.stepped === 1 && up.prevents === 1,
      JSON.stringify({ down, up }),
    )
  }
  {
    /* Enter and Tab both take the highlighted candidate — and take *that* one,
       not whatever the handler happened to name. `onAccept` with no argument is
       how a completion inserts the wrong row. */
    const taken = []
    for (const key of ['Enter', 'Tab']) {
      let accepted = null
      let prevents = 0
      const tree = sqlPaint('suggest accept ' + key, {
        t,
        sources: shards,
        statement: 'select * from stock_move sm where sm.',
        suggestOpen: true,
        suggestItems,
        suggestIndex: 1,
        onAccept: (item) => { accepted = item },
      })
      const box = tree ? collect(tree, (node) => node.type === 'textarea')[0] : null
      const keyPress = box && typeof box.props.onKeyDown === 'function' ? box.props.onKeyDown : null
      if (keyPress) keyPress({ key, preventDefault: () => { prevents += 1 } })
      taken.push({ key, name: accepted && accepted.name, prevents })
    }
    check(
      'sql page: Enter and Tab accept the highlighted candidate',
      taken.length === 2 &&
        taken.every((entry) => entry.name === 'sku' && entry.prevents === 1),
      JSON.stringify(taken),
    )
  }
  /* A Chinese reader typing pinyin gets `isComposing` on every candidate Enter.
     Taking that key would insert a table name into the middle of a word — so the
     handler must take nothing at all, and not even prevent the default that
     commits the candidate. */
  {
    let accepted = 0
    let stepped = 0
    let dismissed = 0
    let prevents = 0
    const imeTree = sqlPaint('suggest ime', {
      t,
      sources: shards,
      statement: 'select * from stock_move sm where sm.',
      suggestOpen: true,
      suggestItems,
      suggestIndex: 1,
      onAccept: () => { accepted += 1 },
      onSuggestIndex: () => { stepped += 1 },
      onDismiss: () => { dismissed += 1 },
    })
    const imeBox = imeTree ? collect(imeTree, (node) => node.type === 'textarea')[0] : null
    const imePress = imeBox && typeof imeBox.props.onKeyDown === 'function' ? imeBox.props.onKeyDown : null
    if (imePress) {
      for (const key of ['Enter', 'Tab', 'ArrowDown', 'ArrowUp', 'Escape'])
        imePress({ key, isComposing: true, preventDefault: () => { prevents += 1 } })
    }
    check(
      'sql page: an IME composition keeps every key',
      accepted === 0 && stepped === 0 && dismissed === 0 && prevents === 0,
      `accepted ${accepted}, stepped ${stepped}, dismissed ${dismissed}, prevents ${prevents}`,
    )
  }
  /* Ctrl+Enter by behaviour: the chord runs the statement even with the list
     open, and Enter does not also accept the highlighted candidate. A source
     match would also pass on a handler that moved the chord below the
     `!suggestOpen` guard. */
  {
    let runs = 0
    let accepted = 0
    let prevents = 0
    const chordTree = sqlPaint('suggest run key', {
      t,
      sources: shards,
      ticked: ['shard-a'],
      statement: 'select * from stock_move sm where sm.',
      suggestOpen: true,
      suggestItems,
      suggestIndex: 1,
      onRun: () => { runs += 1 },
      onAccept: () => { accepted += 1 },
    })
    const chordBox = chordTree ? collect(chordTree, (node) => node.type === 'textarea')[0] : null
    const chordPress = chordBox && typeof chordBox.props.onKeyDown === 'function' ? chordBox.props.onKeyDown : null
    if (chordPress) chordPress({ key: 'Enter', ctrlKey: true, preventDefault: () => { prevents += 1 } })
    check(
      'sql page: Ctrl+Enter runs even while the list is open',
      runs === 1 && accepted === 0 && prevents === 1,
      `runs ${runs}, accepted ${accepted}, prevents ${prevents}`,
    )
  }
  /* `onCaret` is the one new prop whose misuse silently breaks the next task:
     the box must report where the caret is, and still pass the text through. */
  {
    let caret = null
    let typed = null
    const caretTree = sqlPaint('suggest caret', {
      t,
      sources: shards,
      statement: 'select ',
      suggestOpen: false,
      onCaret: (at) => { caret = at },
      onChange: (value) => { typed = value },
    })
    const caretBox = caretTree ? collect(caretTree, (node) => node.type === 'textarea')[0] : null
    if (caretBox && typeof caretBox.props.onChange === 'function')
      caretBox.props.onChange({ target: { value: 'x', selectionStart: 2 } })
    check(
      'sql page: typing reports the caret position',
      caret === 2 && typed === 'x',
      `caret ${String(caret)}, typed ${String(typed)}`,
    )
  }
  {
    let forced = 0
    let prevents = 0
    let dismissed = 0
    const forceTree = sqlPaint('suggest force', {
      t,
      sources: shards,
      statement: 'select ',
      suggestOpen: false,
      onForce: () => { forced += 1 },
      onDismiss: () => { dismissed += 1 },
    })
    const forceBox = forceTree ? collect(forceTree, (node) => node.type === 'textarea')[0] : null
    const forcePress = forceBox && typeof forceBox.props.onKeyDown === 'function' ? forceBox.props.onKeyDown : null
    /* The list is shut here, so the chord is the only thing that can open it —
       which is exactly the state a handler that put the chord below the
       `!suggestOpen` guard would fail in. */
    if (forcePress) {
      forcePress({ key: ' ', ctrlKey: true, preventDefault: () => { prevents += 1 } })
      forcePress({ key: ' ', preventDefault: () => {} })
    }
    check(
      'sql page: Ctrl+Space opens the list, and a bare space does not',
      forced === 1 && prevents === 1 && dismissed === 0,
      `forced ${forced}, prevents ${prevents}`,
    )
  }
  /* A list can be open with only notes in it — a loading or failed read has no
     candidate to accept. With no candidates the arrows, Enter and Tab must not
     be taken from the multi-line box, while Escape still dismisses. Pressing the
     keys is the whole check: an earlier version of this also grepped the
     handler's source for the guard, which proved only that the words were still
     there, and was removed once this one covered it. */
  {
    let dismissed = 0
    let accepted = 0
    let stepped = 0
    let prevents = 0
    const emptyTree = sqlPaint('suggest empty keys', {
      t,
      sources: shards,
      suggestOpen: true,
      suggestItems: [],
      suggestNotes: [{ kind: 'loading', source: 'shard-a', table: 'customer' }],
      onDismiss: () => { dismissed += 1 },
      onAccept: () => { accepted += 1 },
      onSuggestIndex: () => { stepped += 1 },
    })
    const emptyBox = emptyTree ? collect(emptyTree, (node) => node.type === 'textarea')[0] : null
    const emptyPress = emptyBox && typeof emptyBox.props.onKeyDown === 'function' ? emptyBox.props.onKeyDown : null
    const emptyKey = (key) => ({ key, preventDefault: () => { prevents += 1 } })
    if (emptyPress) {
      emptyPress(emptyKey('ArrowDown'))
      emptyPress(emptyKey('ArrowUp'))
      emptyPress(emptyKey('Enter'))
      emptyPress(emptyKey('Tab'))
    }
    const beforeEscape = { accepted, stepped, prevents }
    if (emptyPress) emptyPress(emptyKey('Escape'))
    check(
      'sql page: with no candidates the arrows, Enter and Tab do nothing, Escape still closes',
      beforeEscape.accepted === 0 &&
        beforeEscape.stepped === 0 &&
        beforeEscape.prevents === 0 &&
        dismissed === 1 &&
        prevents === 1,
      `${JSON.stringify(beforeEscape)} / dismissed ${dismissed}, prevents ${prevents}`,
    )
  }
}

/* The page owns every effect; the panel owns none. These are structural: the
   stub React never runs an effect, so what can be checked here is that the
   wiring exists and is pointed at the right routes. The behaviour it drives is
   already pinned by the pure-function checks above. */
check(
  'sql page: the page asks the host for the ticked sources’ table names',
  /apiGet\(sqlCatalogPath\(wanted\)\)/.test(appSource) && /sqlCatalogFailed\(current, wanted\)/.test(appSource),
  '',
)
check(
  'sql page: a cold source is filled by the page through the schema route and read back',
  /apiGet\(sqlCatalogFillPath\(/.test(appSource) &&
    /sqlCatalogFillRead\(/.test(appSource) &&
    /sqlCatalogFillFailed\(/.test(appSource) &&
    /sqlCatalogFilling\(/.test(appSource),
  '',
)
check(
  'sql page: a fill marks its source in flight before asking',
  /const fillSqlCatalog = async \(ids\) => \{[\s\S]*setSqlCatalog\(\(current\) => sqlCatalogFilling\(current, wanted\)\)[\s\S]*apiGet\(sqlCatalogFillPath\(/.test(appSource),
  '',
)
check(
  'sql page: a column is read through the existing schema route',
  /apiGet\(sqlColumnPath\(source, table\)\)/.test(appSource),
  '',
)
check(
  'sql page: the page decides the completion, the panel only draws it',
  /sqlSuggest\(\{/.test(appSource) && /suggestItems: /.test(appSource),
  '',
)
/* Accepting is a splice, and the splice is the one place the range could come
   from the wrong place: it must be taken from the suggestion, and it must be
   clamped to the box. A suggestion computed against a shorter statement than
   the box now holds would otherwise splice past its end and throw away text. */
check(
  'sql page: accepting a completion replaces the range the suggestion gave',
  /Math\.min\(sqlStatement\.length, Number\(item\.start\)/.test(appSource) &&
    /Math\.min\(sqlStatement\.length, Number\(item\.end\)/.test(appSource) &&
    /sqlStatement\.slice\(0, start\)/.test(appSource) &&
    /sqlStatement\.slice\(end\)/.test(appSource) &&
    /item\.insert/.test(appSource),
  '',
)
/* A body of `client.parts/app.js` cut out by its own header, so a check can ask
 * what one function does rather than whether a string occurs somewhere in a
 * 12,700-line file. `remember('sqlStatement'` occurs twice and
 * `setSqlSuggestDismissed(false)` four times; matching the whole file would call
 * a dead branch beside a live one covered.
 *
 * The body ends at its matching brace, counted rather than guessed from
 * indentation: `onCaret` and `onChange` are sibling properties of one object and
 * both close at the same indent, so an indent rule would cut the first short. */
/* These lines are matched only at the start of a line, which is what makes a
 * commented-out copy fail: `// sqlApplyCaret(...)` does not begin with the code.
 * That alone was not enough. A `/* ... *\/` block comment leaves the line's own
 * text intact and merely wraps it, and an `if (false) { ... }` leaves the line
 * exactly as written, so both restored the caret bug with this file still green
 * — seven lines, every one of them the bug this branch exists to fix. Hence
 * `codeOnly`: every line is reduced to its code before a pattern is tried
 * against it, and a line whose code is empty satisfies nothing.
 *
 * It is a scanner, not a regular expression, because the prose in the parts is
 * full of apostrophes: `page's` would open a string for anything that tracks
 * quotes without knowing where comments end. Reading a line at a time, and
 * carrying only one bit — "am I inside a block comment" — across lines, is
 * enough here and cannot swallow the file. */
const atLineStart = (pattern) => new RegExp(`(^|\\n)[ \\t]*${pattern}`)
const codeOnly = (source) => {
  const out = []
  let block = false
  for (const raw of String(source).split('\n')) {
    let line = raw
    if (block) {
      const close = line.indexOf('*/')
      if (close < 0) {
        out.push('')
        continue
      }
      line = ' '.repeat(close + 2) + line.slice(close + 2)
      block = false
    }
    let kept = ''
    let at = 0
    while (at < line.length) {
      const ch = line[at]
      if (ch === '"' || ch === "'" || ch === '`') {
        let to = at + 1
        while (to < line.length) {
          if (line[to] === '\\') {
            to += 2
            continue
          }
          if (line[to] === ch) {
            to += 1
            break
          }
          to += 1
        }
        kept += line.slice(at, to)
        at = to
        continue
      }
      if (ch === '/' && line[at + 1] === '/') break
      if (ch === '/' && line[at + 1] === '*') {
        const close = line.indexOf('*/', at + 2)
        if (close < 0) {
          block = true
          break
        }
        at = close + 2
        continue
      }
      kept += ch
      at += 1
    }
    out.push(kept)
  }
  /* A block guarded by a constant false is as dead as a comment, and `if
     (false) {` on its own line leaves every line inside it starting with the
     code — so the start-of-line rule alone let the whole caret fix be switched
     off without a single check moving. Only the plainly constant guards count;
     this is not a flow analysis and must not grow into one. */
  const DEAD_GUARD = /^(if|while)\s*\(\s*(false|0)\s*\)/
  for (let i = 0; i < out.length; i += 1) {
    const line = out[i]
    if (!DEAD_GUARD.test(line)) continue
    let depth = 0
    let j = i
    let opened = false
    for (; j < out.length; j += 1) {
      for (const ch of out[j]) {
        if (ch === '{') {
          depth += 1
          opened = true
        } else if (ch === '}') depth -= 1
      }
      if (opened && depth <= 0) break
    }
    if (!opened) {
      /* A guard with no braces dies at the end of its own line. */
      j = i
    }
    for (let k = i; k <= j; k += 1) out[k] = ''
  }
  return out.join('\n')
}
/* The two together: a pattern that must be code, not prose, not a comment, and
 * not inside a block guarded by a constant false. */
const hasCode = (source, pattern) => atLineStart(pattern).test(codeOnly(source))
const sqlBody = (header) => {
  const at = appSource.indexOf(header)
  if (at < 0) return ''
  const open = appSource.indexOf('{', at + header.length - 1)
  if (open < 0) return ''
  let depth = 0
  let quote = ''
  for (let i = open; i < appSource.length; i += 1) {
    const ch = appSource[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      continue
    }
    /* A comment may hold an unbalanced brace — these two functions both carry
       prose above a line of code. */
    if (ch === '/' && appSource[i + 1] === '/') {
      const stop = appSource.indexOf('\n', i)
      i = stop < 0 ? appSource.length : stop
      continue
    }
    if (ch === '/' && appSource[i + 1] === '*') {
      const stop = appSource.indexOf('*/', i + 2)
      i = stop < 0 ? appSource.length : stop + 1
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return appSource.slice(open, i + 1)
    }
  }
  return ''
}
check(
  'sql page: accepting a completion keeps the box and the caret in step',
  hasCode(sqlBody('const acceptSqlSuggestion = (item) => {'), 'setSqlCaret\\(start \\+ insert\\.length\\)') &&
    hasCode(sqlBody('const acceptSqlSuggestion = (item) => {'), "remember\\('sqlStatement'"),
  '',
)
/* The accept has to park the offset it wants, not only compute it. `setSqlCaret`
 * feeds the suggestion state; the box is moved from a parked offset after the
 * render that carries the new text. Dropping that line leaves everything
 * compiling and every other check green, while the caret stays where it was and
 * the next word typed lands inside the accepted one — which is exactly the bug
 * this branch exists to fix, so it gets its own assertion instead of riding on
 * the one above. */
check(
  'sql page: an accepted completion parks the offset the box will take',
  hasCode(
    sqlBody('const acceptSqlSuggestion = (item) => {'),
    'sqlPendingCaret\\.current = start \\+ insert\\.length',
  ),
  sqlBody('const acceptSqlSuggestion = (item) => {').slice(0, 400),
)
/* The effect that consumes the parked offset, sliced from its own dep list so a
 * second `React.useEffect(() => {` earlier in the file cannot be mistaken for it.
 * Both halves live here and neither was checked: the call that applies the
 * offset, and the line that consumes it. A parked offset that is applied and
 * never cleared is reapplied by every later render the statement takes part in,
 * which drags the caret back to where the last accepted word ended. */
{
  const effectAt = appSource.indexOf('}, [sqlStatement])')
  const effectOpen = effectAt < 0 ? -1 : appSource.lastIndexOf('React.useEffect(', effectAt)
  const applyBody =
    effectAt < 0 || effectOpen < 0 ? '' : appSource.slice(effectOpen, effectAt + '}, [sqlStatement])'.length)
  check(
    'sql page: applying the parked offset consumes it',
    hasCode(applyBody, 'sqlPendingCaret\\.current = null'),
    applyBody.slice(0, 300),
  )
}
/* The offset is only ever used if something reads it. Both halves of that path
 * are asserted by name, because a parked offset nobody applies is dead weight
 * that reads like a fix. */
{
  /* Both lines are matched at the start of a line: `ref: props.sqlBoxRef` also
     occurs in the prose above the textarea, and commenting either line out is how
     the caret bug gets reintroduced — a copy prefixed with `//` no longer begins
     with the code, so it cannot satisfy these. `/* *\/` and `if (false)` keep the
     line's own text intact, which is why the match is taken against `codeOnly`. */
  const boxRefInTextarea = hasCode(appSource, 'ref: props\\.sqlBoxRef')
  check(
    'sql page: the textarea takes the ref it is handed',
    boxRefInTextarea,
    boxRefInTextarea ? '' : 'the textarea draws without a ref, so nothing can move its caret',
  )
  const applyInEffect = hasCode(appSource, 'if \\(!sqlApplyCaret\\(sqlBoxRef\\.current, pending\\)\\) return')
  check(
    'sql page: the parked offset is applied after the render that carries the text',
    applyInEffect,
    'nothing reads the parked offset, so accepting a completion leaves the caret where it was',
  )
}
/* Two switches clear the dismissal, and they clear it for different reasons: a
 * keystroke means the reader is asking again, and a caret move means they went
 * back to a place they meant to complete. Losing either leaves the list shut
 * after the one gesture that should reopen it. */
{
  const caretBody = sqlBody('onCaret: (caret) => {')
  const changeBody = sqlBody('onChange: (text) => {')
  check(
    'sql page: an edit un-dismisses the list',
    hasCode(changeBody, 'setSqlSuggestDismissed\\(false\\)'),
    changeBody.slice(0, 200),
  )
  check(
    'sql page: a caret move un-dismisses the list, and ends the Ctrl+Space override',
    hasCode(caretBody, 'setSqlSuggestDismissed\\(false\\)') &&
      hasCode(caretBody, 'setSqlSuggestForced\\(false\\)'),
    caretBody.slice(0, 200),
  )
  /* A parked offset outlives the accept only until the reader does something of
     their own. Without these two clears the offset survives the next keystroke
     and is applied by a later render, moving the caret back to where the last
     accepted word ended — the same class of bug as the one the park fixes, only
     intermittent, which is why neither line may go unchecked. */
  check(
    'sql page: typing clears the offset an accept parked',
    hasCode(changeBody, 'sqlPendingCaret\\.current = null'),
    changeBody.slice(0, 200),
  )
  check(
    'sql page: a caret move clears the offset an accept parked',
    hasCode(caretBody, 'sqlPendingCaret\\.current = null'),
    caretBody.slice(0, 200),
  )
}

/* Accepting a completion has to move the caret in the box, not only in the
 * suggestion state. Type `sel`, accept `select`, press space, and the next word
 * lands in the middle of the word you just accepted unless the box itself was
 * moved. The React stub has no textarea, so the rule is exercised as a function
 * against a recorder that stands in for one — including the boxes it must refuse
 * to touch. */
{
  const { sqlApplyCaret } = mod.__test
  check('sql page: the caret rule is exported for the tests', typeof sqlApplyCaret === 'function', typeof sqlApplyCaret)
  const recorder = () => {
    const calls = []
    return {
      calls,
      focus() {
        calls.push('focus')
      },
      setSelectionRange(start, end) {
        calls.push(`range:${start}:${end}`)
      },
    }
  }
  const box = recorder()
  const applied = typeof sqlApplyCaret === 'function' ? sqlApplyCaret(box, 7) : false
  check(
    'sql page: an accepted completion moves the box caret and focuses it',
    applied === true && box.calls.join(',') === 'focus,range:7:7',
    box.calls.join(','),
  )
  /* Nothing pending is the ordinary state during typing, and a box that has not
     painted yet is the ordinary state on the first render. Neither may throw, and
     neither may be reported as applied —the caller drops its pending offset only
     when it was used, so a false answer here keeps it for the next render. */
  const quiet = recorder()
  check(
    'sql page: no pending caret means no move',
    sqlApplyCaret(quiet, null) === false && sqlApplyCaret(quiet, undefined) === false && quiet.calls.length === 0,
    quiet.calls.join(','),
  )
  check('sql page: no box means no move and no throw', sqlApplyCaret(null, 4) === false, 'threw or lied')
  /* A box that only focuses (no selection API at all) must not be reported as
     having taken the caret, or the pending offset is dropped and the next render
     never tries again. */
  const focusOnly = { calls: [], focus() { this.calls.push('focus') } }
  check(
    'sql page: a box without a selection API is not reported as moved',
    sqlApplyCaret(focusOnly, 4) === false && focusOnly.calls.join(',') === 'focus',
    focusOnly.calls.join(','),
  )
  /* The offset comes from a string index, and a negative or non-numeric one would
     throw inside setSelectionRange on a real textarea. Clamped, not trusted. */
  const clamped = recorder()
  sqlApplyCaret(clamped, -3)
  const odd = recorder()
  sqlApplyCaret(odd, Number.NaN)
  check(
    'sql page: a nonsense offset is clamped instead of thrown',
    clamped.calls.join(',') === 'focus,range:0:0' && odd.calls.join(',') === 'focus,range:0:0',
    `${clamped.calls.join(',')} | ${odd.calls.join(',')}`,
  )
}

// One cache-map rule decides whether a source is asked again, and getting it
// wrong is invisible until the reader hits a source whose cache read failed:
// "has an entry" is not "has an answer". A `missing` entry means the read said
// it had nothing cached — the honest answer, and the one a retry has to be able
// to leave behind.
{
  const { sqlCatalogWanted, sqlNeedsUnique } = mod.__test
  check(
    'sql page: the catalog rules are exported',
    typeof sqlCatalogWanted === 'function' && typeof sqlNeedsUnique === 'function',
  )
  check(
    'sql page: a source never read is wanted',
    sqlCatalogWanted(['one'], {}).join(',') === 'one',
  )
  check(
    'sql page: a source that answered is not asked again',
    sqlCatalogWanted(['one'], { one: { tables: [{ name: 'stock_move' }], truncated: false } }).length === 0,
    JSON.stringify(sqlCatalogWanted(['one'], { one: { tables: [{ name: 'stock_move' }], truncated: false } })),
  )
  check(
    'sql page: a source whose cache read failed is asked again',
    sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true } }).join(',') === 'one',
  )
  check(
    'sql page: a source that answered nothing still counts as answered when the flag is absent',
    sqlCatalogWanted(['one'], { one: { tables: [] } }).length === 0,
    JSON.stringify(sqlCatalogWanted(['one'], { one: { tables: [] } })),
  )
  check(
    'sql page: a source whose fill is in flight is not asked again',
    sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true, filling: true } }).length === 0,
    JSON.stringify(sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true, filling: true } })),
  )
  check(
    'sql page: a source whose fill failed is not asked again on its own',
    sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true, error: 'timeout' } }).length === 0,
    JSON.stringify(sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true, error: 'timeout' } })),
  )
  check(
    'sql page: a fresh missing source is still wanted',
    sqlCatalogWanted(['one'], { one: { tables: [], truncated: false, missing: true } }).join(',') === 'one',
  )
  check(
    'sql page: one table under two aliases is one column read',
    sqlNeedsUnique([
      { source: 'one', table: 'stock_move' },
      { source: 'one', table: 'stock_move' },
      { source: 'one', table: 'ledger' },
    ]).length === 2,
    String(
      sqlNeedsUnique([
        { source: 'one', table: 'stock_move' },
        { source: 'one', table: 'stock_move' },
        { source: 'one', table: 'ledger' },
      ]).length,
    ),
  )
  check(
    'sql page: the same table on two sources is two column reads',
    sqlNeedsUnique([
      { source: 'one', table: 'stock_move' },
      { source: 'two', table: 'stock_move' },
    ]).length === 2,
  )
}

// The remembered tab has to actually open the SQL page, and the page's run is
// gated on that tab value — so the wiring checks below would mean nothing
// against a panel sitting on the source list. It cannot be checked by counting
// a textarea: the body of every tab waits for the source list to load, and the
// stub React never runs an effect, so the panel stays on its loading line. The
// selected tab is the part that is drawn either way.
{
  const bag = new Map([['dsh-db-mcp:panel', JSON.stringify({ tab: 'sql' })]])
  globalThis.localStorage = {
    getItem: (key) => (bag.has(key) ? bag.get(key) : null),
    setItem: (key, value) => bag.set(key, String(value)),
    removeItem: (key) => bag.delete(key),
  }
  const wired = render('sql page wired', () =>
    MainPanel({ t: (key) => key, useResource: undefined, useWorkspaces: undefined }),
  )
  check('sql page: the page still paints with the completion wired in', wired !== null, 'threw')
  const chosen = wired
    ? collect(wired, (node) => node.type === 'button' && node.props.role === 'tab' && node.props['aria-selected'] === true)
    : []
  check(
    'sql page: the remembered SQL tab is the one that opens',
    chosen.length === 1 && texts(chosen[0]).join('') === 'tab.sql',
    chosen.map((node) => texts(node).join('')).join('|'),
  )
  delete globalThis.localStorage
}

// The two retries are the panel's, not the presentational page's: the page is
// handed a function for each, so a failed column read and a cold catalog can be
// asked for again without the page knowing where the data lives.
check(
  'sql page: both retries are wired from the page to the panel',
  /onRetryColumns: retrySqlColumns/.test(appSource) && /onRetrySource: retrySqlCatalog/.test(appSource),
  '',
)

/* A describe that fails answers 200 with `ok: false`, and `apiGet` only throws
   on a bad status. Reading `columns` without the flag cached "this table has no
   columns" — the one answer that draws no note and offers no retry. The rule is
   pinned by behaviour, not by searching the source: `payload.ok === false`
   appears at twenty other call sites, so a text check kept passing against a
   file that had lost this one. */
{
  const { sqlColumnRead } = mod.__test
  check('sql page: the describe rule is exported', typeof sqlColumnRead === 'function')
  if (typeof sqlColumnRead === 'function') {
    check('sql page: a failed describe is an error', Boolean(sqlColumnRead({ ok: false, error: { code: 'x' } }).error))
    /* The reason has to survive the rule: "no such table" and "permission
       denied" are the same blank column list and different things to do about
       it, and the note can only say which if the rule keeps the envelope. */
    check(
      'sql page: a failed describe keeps what the server said',
      (() => {
        const sent = { code: 'table.missing', message: 'no such table' }
        const read = sqlColumnRead({ ok: false, error: sent })
        return read.error === sent
      })(),
      JSON.stringify(sqlColumnRead({ ok: false, error: { code: 'table.missing' } })),
    )
    check('sql page: a describe with no columns is an error', sqlColumnRead({ ok: true, columns: [] }).error === true)
    check('sql page: a missing reply is an error', sqlColumnRead(null).error === true && sqlColumnRead(undefined).error === true)
    const good = sqlColumnRead({ ok: true, columns: [{ name: 'id', type: 'bigint' }, { name: 'sku', type: 'varchar' }] })
    check(
      'sql page: a describe with columns maps name to type',
      !good.error && good.columns.id === 'bigint' && good.columns.sku === 'varchar',
      JSON.stringify(good),
    )
    check(
      'sql page: a nameless column is dropped rather than stored under an empty key',
      Object.keys(sqlColumnRead({ ok: true, columns: [{ name: '', type: 'x' }, { name: 'id', type: 'int' }] }).columns).join(',') === 'id',
    )
    /* The reply the route actually sends for a table it could not read has no
       `columns` at all — the earlier code read that as an empty map and cached
       it. */
    check(
      'sql page: a failed describe with no columns field is an error',
      Boolean(sqlColumnRead({ ok: false, datasource: 'a', table: 't', error: { code: 'table.missing' } }).error),
    )
  }
}
/* The completion cache's four transitions and its two URLs. The pure rules live
   in the app so a failed read, a stale column list and a repeated request can
   be exercised without a browser — each of these checks failed on the mutant
   that removed the rule. */
{
  const {
    sqlCatalogPath,
    sqlCatalogFillPath,
    sqlCatalogFillRead,
    sqlCatalogFilling,
    sqlCatalogFillFailed,
    sqlColumnPath,
    sqlColumnsOpening,
    sqlColumnError,
    sqlColumnLoaded,
    sqlCatalogFailed,
  } = mod.__test
  check(
    'sql page: the catalog path encodes every id and joins them with commas',
    sqlCatalogPath(['shard a', 'b&c']) === '/sql/catalog?datasources=shard%20a,b%26c',
    sqlCatalogPath(['shard a', 'b&c']),
  )
  check(
    'sql page: the fill path encodes the source and asks for the catalogue cap',
    sqlCatalogFillPath('shard a') === '/schema?datasource=shard%20a&limit=2000',
    sqlCatalogFillPath('shard a'),
  )
  check('sql page: a fill with no reply is an error', sqlCatalogFillRead(null).error === true && sqlCatalogFillRead(undefined).error === true)
  check(
    'sql page: a fill with ok:false keeps what the server said',
    (() => {
      const sent = { code: 'infra_error', message: 'connection timed out after 10s' }
      const read = sqlCatalogFillRead({ ok: false, error: sent })
      return read.error === sent
    })(),
    JSON.stringify(sqlCatalogFillRead({ ok: false, error: { code: 'x' } })),
  )
  check(
    'sql page: a fill that answers ok:true is a success even with no tables',
    sqlCatalogFillRead({ ok: true, datasource: 'one', tables: [], schemas: [], truncated: false }).ok === true,
    JSON.stringify(sqlCatalogFillRead({ ok: true, tables: [] })),
  )
  check('sql page: a reply without ok:true is an error', sqlCatalogFillRead({ tables: [] }).error === true)
  const fillingState = sqlCatalogFilling(
    { sources: { one: { tables: [{ name: 't' }], truncated: true, missing: true, error: 'old' } } },
    ['one', 'two'],
  )
  check(
    'sql page: marking a fill keeps what was cached and drops the old failure',
    fillingState.sources.one.filling === true &&
      fillingState.sources.one.error === undefined &&
      fillingState.sources.one.tables.length === 1 &&
      fillingState.sources.one.truncated === true &&
      fillingState.sources.two.filling === true &&
      fillingState.sources.two.missing === true,
    JSON.stringify(fillingState),
  )
  const fillFailedState = sqlCatalogFillFailed(
    { sources: { one: { tables: [{ name: 't' }], truncated: true, missing: true, filling: true } } },
    ['one'],
    'timeout',
  )
  check(
    'sql page: a failed fill is a cold note with a reason and no in-flight flag',
    fillFailedState.sources.one.error === 'timeout' &&
      fillFailedState.sources.one.missing === true &&
      fillFailedState.sources.one.tables.length === 0 &&
      fillFailedState.sources.one.truncated === false &&
      fillFailedState.sources.one.filling === undefined,
    JSON.stringify(fillFailedState),
  )
  check(
    'sql page: the column path encodes the source and the table',
    sqlColumnPath('shard a', 't&1') === '/schema?datasource=shard%20a&table=t%261',
    sqlColumnPath('shard a', 't&1'),
  )
  const held = { k: { columns: { id: 'bigint' } } }
  check(
    'sql page: opening a column read already held changes nothing',
    sqlColumnsOpening(held, 'k') === held,
    JSON.stringify(sqlColumnsOpening(held, 'k')),
  )
  check(
    'sql page: opening a column read not held marks it loading',
    sqlColumnsOpening({}, 'k').k.loading === true,
    JSON.stringify(sqlColumnsOpening({}, 'k')),
  )
  const stale = { k: { columns: { id: 'bigint' } } }
  const failed = sqlColumnError(stale, 'k', 'boom')
  check(
    'sql page: a failed column read drops the stale column list',
    failed.k.error === 'boom' && !Object.prototype.hasOwnProperty.call(failed.k, 'columns'),
    JSON.stringify(failed),
  )
  check(
    'sql page: a successful column read stores the mapped columns',
    sqlColumnLoaded({}, 'k', { id: 'bigint' }).k.columns.id === 'bigint',
    JSON.stringify(sqlColumnLoaded({}, 'k', { id: 'bigint' })),
  )
  const failedCatalog = sqlCatalogFailed({ sources: {} }, ['one', 'two'])
  check(
    'sql page: a catalog read that threw marks every wanted source missing',
    failedCatalog.sources.one.missing === true &&
      failedCatalog.sources.one.tables.length === 0 &&
      failedCatalog.sources.two.missing === true,
    JSON.stringify(failedCatalog),
  )
  const keptCatalog = sqlCatalogFailed({ sources: { one: { tables: [{ name: 't' }] } } }, ['one'])
  check(
    'sql page: a catalog read that threw keeps what was already cached',
    keptCatalog.sources.one.tables.length === 1,
    JSON.stringify(keptCatalog),
  )
}
check(
  'sql page: retrying the catalog asks the source again',
  /setSqlCatalogRetry\(\(count\) => count \+ 1\)/.test(appSource) && /sqlCatalogRetry\]/.test(appSource),
  '',
)

// the component's own header still took a min-height plus a bottom margin when
// it rendered empty — about thirty pixels of nothing above the list.
const { Card } = mod.__test
if (typeof Card !== 'function') {
  check('card: exported for testing', false, 'Card missing')
} else {
  const bare = Card({ title: null, children: 'body' })
  const bareHeads = collect(bare, (node) => node.props.className === 'dbmcp-card-head')
  check('card: no header at all when it has nothing to say', bareHeads.length === 0, `got ${bareHeads.length}`)
  const titled = Card({ title: 'Audit', children: 'body' })
  const titledHeads = collect(titled, (node) => node.props.className === 'dbmcp-card-head')
  const titledNames = collect(titled, (node) => node.props.className === 'dbmcp-card-title')
  check('card: a titled card still gets its header', titledHeads.length === 1 && titledNames.length === 1)
  const asideOnly = Card({ title: null, aside: '3', children: 'body' })
  check(
    'card: an aside alone still earns the header',
    collect(asideOnly, (node) => node.props.className === 'dbmcp-card-head').length === 1,
  )
}

// Palette assertions: custom themes may hand us translucent tokens (a wallpaper
// shines through), so the panel composites them into opaque colours.
const paletteOf = mod.__test.paletteOf
const parseColor = mod.__test.parseColor
const HEX = /^#[0-9a-f]{6}$/
const luma = (hex) => {
  const n = Number.parseInt(hex.slice(1), 16)
  return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)
}

if (typeof paletteOf !== 'function' || typeof parseColor !== 'function') {
  check('palette: exported for testing', false, 'paletteOf/parseColor missing')
} else {
  // A translucent wallpaper theme: every background arrives with alpha < 1.
  const wallpaper = {
    active: {
      id: 'wallpaper',
      colorScheme: 'dark',
      tokens: {
        '--dsw-alias-bg-base': 'rgba(20, 24, 31, 0.35)',
        '--dsw-alias-bg-layer-1': 'rgba(255, 255, 255, 0.06)',
        '--dsw-alias-bg-layer-2': 'rgba(255, 255, 255, 0.12)',
        '--dsw-alias-border-l1': 'rgba(255, 255, 255, 0.14)',
        '--dsw-alias-label-primary': 'rgba(255, 255, 255, 0.92)',
        '--dsw-alias-brand-primary': 'rgba(90, 160, 255, 0.8)',
      },
    },
    revision: 7,
  }
  const palette = paletteOf(wallpaper)
  const opaque = Object.entries(palette).filter(([, value]) => !HEX.test(String(value)))
  check('palette: every alias resolves to an opaque hex', opaque.length === 0, JSON.stringify(opaque))
  check('palette: covers the aliases the stylesheet reads', Object.keys(palette).length >= 12, `${Object.keys(palette).length}`)
  check('palette: a translucent canvas is flattened, not dropped', luma(palette['--dsw-alias-bg-base']) < 60, palette['--dsw-alias-bg-base'])
  check(
    'palette: layers stay distinguishable from the canvas',
    palette['--dsw-alias-bg-layer-1'] !== palette['--dsw-alias-bg-base'] &&
      palette['--dsw-alias-bg-layer-2'] !== palette['--dsw-alias-bg-layer-1'],
    `${palette['--dsw-alias-bg-base']} / ${palette['--dsw-alias-bg-layer-1']} / ${palette['--dsw-alias-bg-layer-2']}`,
  )
  check('palette: secondary ink is dimmer than primary', luma(palette['--dsw-alias-label-secondary']) < luma(palette['--dsw-alias-label-primary']))

  // Pure black: the theme offers no layer colours at all, so they are lifted.
  const black = paletteOf({ active: { id: 'black', colorScheme: 'dark', tokens: {} }, revision: 1 })
  check('palette: pure black keeps the page near-black', luma(black['--dsw-alias-bg-base']) < 16, black['--dsw-alias-bg-base'])
  check(
    'palette: pure black still separates cards',
    luma(black['--dsw-alias-bg-layer-1']) > luma(black['--dsw-alias-bg-base']) + 8,
    `${black['--dsw-alias-bg-base']} -> ${black['--dsw-alias-bg-layer-1']}`,
  )
  check(
    'palette: pure black borders are visible',
    luma(black['--dsw-alias-border-l1']) > luma(black['--dsw-alias-bg-layer-1']) + 8,
    `${black['--dsw-alias-bg-layer-1']} vs ${black['--dsw-alias-border-l1']}`,
  )

  // Pure white: the same lift, in the other direction.
  const white = paletteOf({ active: { id: 'white', colorScheme: 'light', tokens: {} }, revision: 2 })
  check('palette: pure white keeps the page white', luma(white['--dsw-alias-bg-base']) > 247, white['--dsw-alias-bg-base'])
  check(
    'palette: pure white still separates cards',
    luma(white['--dsw-alias-bg-layer-1']) < luma(white['--dsw-alias-bg-base']) - 4,
    `${white['--dsw-alias-bg-base']} -> ${white['--dsw-alias-bg-layer-1']}`,
  )
  check('palette: parseColor understands the shapes themes send', ['#abc', '#aabbcc', 'rgb(1, 2, 3)', 'rgba(1, 2, 3, 0.5)'].every((value) => parseColor(value) !== null))

  // A skin that paints a wallpaper behind the app hands out a clear canvas.
  // The page must stay truly transparent so the wallpaper shows through, while
  // surfaces that cannot show a picture get the derived opaque recess.
  const clear = paletteOf({
    active: {
      id: 'maid-atelier',
      colorScheme: 'dark',
      tokens: {
        '--dsw-alias-bg-base': 'rgba(0, 0, 0, 0)',
        '--dsw-alias-bg-layer-1': 'rgba(255, 255, 255, 0.08)',
        '--dsw-alias-bg-layer-2': 'rgba(255, 255, 255, 0.16)',
      },
    },
    revision: 9,
  })
  check('palette: a clear canvas stays transparent', clear['--dsw-alias-bg-base'] === 'transparent', clear['--dsw-alias-bg-base'])
  check('palette: the recess is opaque even when the page is clear', HEX.test(clear['--dbmcp-recess']), clear['--dbmcp-recess'])
  check('palette: the recess is the flattened canvas, not dropped', luma(clear['--dbmcp-recess']) < 60, clear['--dbmcp-recess'])
  check('palette: layers keep the skin raw value when the page is clear', clear['--dsw-alias-bg-layer-1'] === 'rgba(255, 255, 255, 0.08)', clear['--dsw-alias-bg-layer-1'])

  // A probe token wins over the snapshot: the live element knows what the skin
  // painted, even when a theme record has gone stale.
  const probed = paletteOf(
    { active: { id: 'x', colorScheme: 'dark', tokens: { '--dsw-alias-bg-base': 'rgb(10, 10, 10)' } }, revision: 3 },
    { '--dsw-alias-bg-base': 'transparent' },
  )
  check('palette: a probe token overrides the snapshot', probed['--dsw-alias-bg-base'] === 'transparent', probed['--dsw-alias-bg-base'])
}

const total = passed + failures.length
if (failures.length > 0) {
  console.log(`render.test: ${passed}/${total} passed`)
  for (const failure of failures) console.log(`  FAIL ${failure}`)
  process.exit(1)
}
console.log(`render.test: ${passed}/${total} passed`)
