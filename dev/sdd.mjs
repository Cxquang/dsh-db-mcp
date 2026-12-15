import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

/* SDD helper: task-brief / review-package / ledger paths, without bash.
   The skill ships bash scripts; this machine's bash is WSL and cannot read
   the Windows checkout, so the same three jobs live here.

   node dev/sdd.mjs brief  <plan> <n>            -> prints brief path
   node dev/sdd.mjs package <plan> <base> <head> -> prints package path
   node dev/sdd.mjs workspace <plan>             -> prints workspace dir */

const [, , command, planArg, a, b] = process.argv
if (!command || !planArg) {
  console.error('usage: node dev/sdd.mjs <brief|package|workspace> <plan> [n|base] [head]')
  process.exit(2)
}

const plan = path.resolve(planArg)
const root = execRoot()
const workspace = path.join(root, '.superpowers', 'sdd', path.basename(plan, '.md'))

function execRoot() {
  /* the worktree that holds the plan file */
  let dir = path.dirname(plan)
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir
    const next = path.dirname(dir)
    if (next === dir) return process.cwd()
    dir = next
  }
}

function tasks() {
  const lines = fs.readFileSync(plan, 'utf8').split('\n')
  const found = []
  let open = null
  lines.forEach((line, index) => {
    const m = /^### Task (\d+):\s*(.+?)\s*$/.exec(line)
    if (m) {
      if (open) found.push({ ...open, to: index })
      open = { n: Number(m[1]), title: m[2], from: index }
      return
    }
    if (open && /^## /.test(line)) {
      found.push({ ...open, to: index })
      open = null
    }
  })
  if (open) found.push({ ...open, to: lines.length })
  return { lines, found }
}

fs.mkdirSync(workspace, { recursive: true })

if (command === 'workspace') {
  console.log(workspace)
  process.exit(0)
}

if (command === 'brief') {
  const n = Number(a)
  const { lines, found } = tasks()
  const task = found.find((one) => one.n === n)
  if (!task) {
    console.error('no task ' + n + '; the plan has ' + found.map((one) => one.n).join(', '))
    process.exit(1)
  }
  const head = [
    '# Task ' + task.n + ': ' + task.title,
    '',
    '> Extracted from `' + path.relative(root, plan).replace(/\\/g, '/') + '` lines ' + (task.from + 1) + '-' + task.to + '.',
    '> This file is the requirements. The plan file itself is not yours to read.',
    '',
  ]
  const file = path.join(workspace, 'task-' + n + '-brief.md')
  fs.writeFileSync(file, head.concat(lines.slice(task.from, task.to)).join('\n') + '\n')
  console.log(file)
  process.exit(0)
}

if (command === 'package') {
  const base = a
  const head = b || 'HEAD'
  const out = []
  out.push('# Review package: ' + path.basename(plan))
  out.push('')
  out.push('Range `' + base + '..' + head + '` in `' + root + '`.')
  out.push('')
  out.push('## Commits')
  out.push('')
  out.push(run('git log --oneline --no-decorate ' + base + '..' + head))
  out.push('## Stat')
  out.push('')
  out.push(run('git diff --stat ' + base + '..' + head))
  out.push('## Diff')
  out.push('')
  out.push('```diff')
  out.push(run('git diff -U10 ' + base + '..' + head))
  out.push('```')
  const file = path.join(workspace, 'review-' + base.slice(0, 7) + '-' + head.slice(0, 7) + '.md')
  fs.writeFileSync(file, out.join('\n') + '\n')
  console.log(file)
  process.exit(0)
}

function run(command) {
  return execFileSync('git', command.split(' ').slice(1), { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
}

console.error('unknown command ' + command)
process.exit(2)
