import { useState } from 'react'
import type { MyCardSummary, RoomView } from '../../protocol/types'
import { getEngines } from '../../runtime/engineBridge'
import { Modal } from '../common/Controls'
import { zh } from '../common/labels'
import { colorLabel, kindLabel } from '../common/uiHelpers'
import { blankUsurper, slotNames, styleOf, type Slot } from './usurper'

type Tab = 'card' | 'packlog'
type Build = Record<string, any>
interface Props {
  open: boolean
  onClose: () => void
  room?: RoomView
  card?: MyCardSummary | null
  servantBuild?: Build
  usurperBuild?: Build
  initialTab?: Tab
}

interface Ability {
  name: string
  body: string
  type?: string
  slot?: Slot
  opt?: string
}

interface Sheet {
  role: string
  title: string
  subtitle: string
  attributes: Array<{ name: string; rank: string }>
  tactics: string
  abilities: Array<{ category: string; name: string; body: string }>
}

function attributes(build: Build, role: 'servantAttrs' | 'usurperAttrs'): Sheet['attributes'] {
  const { levels, attrs } = getEngines().R[role]
  return attrs.map(({ k, n }: { k: string; n: string }) => {
    const value = build.attrs?.[k]
    return { name: n, rank: levels[value] ?? String(value ?? '—') }
  })
}

function servantSheet(b: Build, kept: string[], room?: RoomView): Sheet {
  const { R } = getEngines()
  const abilities: Ability[] = b.abilities ?? kept.map(id => room?.cards?.[id]).filter(Boolean)
  const cls = R.classes.find((c: { id: string }) => c.id === b.cls)
  const innate: Ability[] = abilities.some(a => a.type === 'class') ? [] :
    (cls?.abilities ?? []).map((a: { name: string; text: string }) => ({ name: a.name, body: a.text, type: 'class' }))
  const t = b.tactic
  return {
    role: '从者',
    title: b.trueName || '真名未定',
    subtitle: '职阶　' + (zh(b.cls) || '未定'),
    attributes: attributes(b, 'servantAttrs'),
    tactics: t ? '战术牌分布　红 ' + (t.r ?? 0) + '　绿 ' + (t.g ?? 0) + '　蓝 ' + (t.b ?? 0) : '战术牌分布　暂无数据',
    abilities: [...innate, ...abilities].map(a => {
      const color = a.opt || b.berserkColor
      const option = a.opt || b.casterOpt
      const choice = a.name === '狂化' && color ? colorLabel(color) : a.name === '阵地作成' && option ? '选项' + option : ''
      return { category: kindLabel(a.type || 'skill'), name: a.name, body: (a.body || '') + (choice ? '\n已选 · ' + choice : '') }
    }),
  }
}

function usurperSheet(u: Build): Sheet {
  const style = styleOf({ ...blankUsurper(), ...u, arch: u.arch, style: u.style, artPick: u.artPick ?? [] })
  const label = style === 'rainbow' ? '万色' : style === 'none' ? '无' : colorLabel(style)
  const abilities: Ability[] = u.abilities ?? Object.entries<string>(u.abil ?? {}).flatMap(([key, raw]) => {
    const text = raw.trim()
    if (!text) return []
    const slot = key.replace(/\d+$/, '') as Slot
    const match = text.match(/^【([^】]*)】([\s\S]*)$/)
    return [{ slot, name: match?.[1] || '自写能力', body: match?.[2].trim() ?? text }]
  })
  return {
    role: '御主',
    title: [u.title, u.name].filter((v, i, a) => v && a.indexOf(v) === i).join(' · ') || '未命名',
    subtitle: '范型　' + (u.arch || '未定'),
    attributes: attributes(u, 'usurperAttrs'),
    tactics: '战术风格　' + (u.styleText || (style && label) || '未定'),
    abilities: abilities.map(a => ({ category: (a.slot && slotNames[a.slot]) || '自写能力', name: a.name, body: a.body })),
  }
}

function asText(sheet: Sheet) {
  return [
    '【' + sheet.role + '】' + (sheet.role === '从者' ? '真名：' : '姓名：') + sheet.title,
    sheet.subtitle,
    sheet.attributes.map(a => a.name + ' ' + a.rank).join('　'),
    sheet.tactics,
    ...sheet.abilities.map(a => '\n' + a.category + '【' + a.name + '】\n' + a.body),
  ].join('\n')
}

function Engraving({ sheet }: { sheet: Sheet }) {
  return (
    <article className="stack" style={{
      fontFamily: 'var(--display)', padding: 'clamp(16px, 4vw, 28px)', color: 'var(--table)',
      background: 'var(--grain), var(--paper)', border: '4px double var(--brass)',
      outline: '1px solid var(--line)', outlineOffset: -10, userSelect: 'text',
    }}>
      <div className="row">
        <strong style={{ color: 'var(--paper)', background: 'var(--seal)', padding: '5px 8px', writingMode: 'vertical-rl', letterSpacing: 3 }}>
          {sheet.role}
        </strong>
        <div style={{ flex: '1 1 140px' }}>
          <h2>{zh(sheet.title)}</h2>
          <span>{sheet.subtitle}</span>
        </div>
      </div>
      <div style={{ display: 'flex', borderBlock: '3px double var(--line)', paddingBlock: 7 }}>
        {sheet.attributes.map(a => (
          <div key={a.name} style={{ flex: 1, textAlign: 'center' }}>
            {a.name}<br /><strong style={{ fontSize: 20, color: 'var(--seal)' }}>{a.rank}</strong>
          </div>
        ))}
      </div>
      <strong style={{ textAlign: 'center' }}>{sheet.tactics}</strong>
      {sheet.abilities.map((a, i) => (
        <section key={i} style={{ borderTop: '1px solid var(--brass)', paddingTop: 9 }}>
          <h3 style={{ color: 'var(--table)' }}>
            <span style={{ color: 'var(--seal)', fontSize: 13 }}>{a.category}　</span>{zh(a.name)}
          </h3>
          <p style={{ whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>{zh(a.body)}</p>
        </section>
      ))}
    </article>
  )
}

interface PackSnapshot {
  pickNo: number
  pack?: string[]
  seats?: string[][]
  rareSeats?: Record<number, boolean[]>
  chosen?: string
}

function packRecord(room: RoomView, seat: number) {
  const player = room.seats?.[seat]
  const snapshots: PackSnapshot[] = Array.isArray(room.packLog) ? room.packLog : []
  const rounds = snapshots.flatMap(r => {
    const ids = r.pack ?? r.seats?.[seat]
    if (!ids?.length) return []
    const cards = ids.map((id, index) => {
      const c = room.cards?.[id]
      return {
        id, name: c?.name || id, type: c?.type === 'noble' ? '宝具' : '技能',
        character: c?.character || '', source: c?.source || '', body: c?.body || '',
        hr: !!c?.hr, rare: !!(r.rareSeats?.[seat]?.[index] ?? c?.hr),
      }
    })
    return [{ pickNo: r.pickNo, count: cards.length, rareCount: cards.filter(c => c.rare).length, cards }]
  })
  return {
    format: 'duck-pack-log', version: 1, exportedAt: new Date().toISOString(),
    roomName: room.room?.name || room.name || room.id || '轮抓',
    seat: seat + 1, seatName: player?.name || '座位' + (seat + 1), roundCount: rounds.length, rounds,
  }
}

type PackRecord = ReturnType<typeof packRecord>

// 与回顾和推演工具的文本解析器共享标题、序号、稀有度标记和正文缩进。
function packText(record: PackRecord) {
  const { roomName, seat, seatName, exportedAt, rounds } = record
  const count = rounds.reduce((n, r) => n + r.count, 0)
  const rare = rounds.reduce((n, r) => n + r.rareCount, 0)
  const out = [
    `包记录 · ${roomName}`, `座位：${seat}. ${seatName}`,
    `共 ${rounds.length} 抓 · ${count} 张 · 有效高稀有度 ★${rare} 张`,
    '导出时间：' + new Date(exportedAt).toLocaleString('zh-CN'), '',
  ]
  const rule = '═'.repeat(40)
  for (const r of rounds) {
    out.push(rule, `第 ${r.pickNo} 抓  ·  ${r.count} 张  ·  有效高稀有度 ★${r.rareCount}`, rule)
    r.cards.forEach((c, index) => {
      out.push([
        `${index + 1}. ${c.rare ? '★ ' : ''}${c.name}`, '[' + c.type + ']',
        c.character && '角色：' + c.character, c.source && '出处：' + c.source, c.rare && '★ 高稀有度',
      ].filter(Boolean).join('  '))
      if (c.body) out.push('   ' + c.body.replace(/\r?\n/g, '\n   '))
      out.push('')
    })
  }
  return out.join('\n')
}

function selectedCards(room: RoomView, seat: number) {
  const chosen = new Map<number, string>()
  const player = room.seats?.[seat]
  const snapshots: PackSnapshot[] = room.packLog ?? []
  // 玩家视图只保留持有列表。额外抓取会使下标偏移，按卡实际出现的最后一包匹配。
  const held = new Set<string>(player?.gave ?? player?.picks ?? []) // 扰动以后看的还是自己当时抓的
  for (const r of snapshots.slice().reverse()) {
    const matches = (r.pack ?? r.seats?.[seat] ?? []).filter(id => held.has(id))
    if (matches.length === 1) chosen.set(r.pickNo, matches[0])
    for (const id of matches) held.delete(id)
    if (r.chosen) chosen.set(r.pickNo, r.chosen)
  }
  // 完整房间有逐抓结算记录，即使卡已被弃置也能准确还原。
  for (const event of room.events ?? []) {
    if (event.type !== 'pickResolved') continue
    const pick = event.picked?.find((p: { seat: number }) => p.seat === seat)
    if (pick) chosen.set(event.pickNo, pick.card)
  }
  if (room.phase === 'drafting' && room.pickNo != null) {
    chosen.delete(room.pickNo)
    if (player?.selection) chosen.set(room.pickNo, player.selection)
  }
  return chosen
}

function download(filename: string, content: string) {
  const type = filename.endsWith('.json') ? 'application/json' : 'text/plain'
  const url = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename.replace(/[\\/:*?"<>|]/g, '_')
  document.body.append(link)
  try { link.click() } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

function Preview({ room, card, servantBuild, usurperBuild }: Pick<Props, 'room' | 'card' | 'servantBuild' | 'usurperBuild'>) {
  const [status, setStatus] = useState('')
  const seat = room?.seats?.[room.seat ?? room.watchSeat ?? 0]
  const servant = servantBuild ?? card ?? room?.build ?? seat?.build
  const usurper = usurperBuild ?? (card ? undefined : room?.usurper ?? seat?.usurper)
  const sheets: Sheet[] = []
  if (servant) sheets.push(servantSheet(servant, room?.kept ?? seat?.kept ?? [], room))
  if (usurper) sheets.push(usurperSheet(usurper))
  if (!sheets.length) return <p>还没有卡面。完成从者或御主建卡后即可预览和导出。</p>

  const summary = !usurper && card?.hasUsurper ? '御主 · ' + (card.usurperName || '未命名') + '（存卡摘要仅含姓名）' : ''
  const text = [...sheets.map(asText), summary].filter(Boolean).join('\n\n') + '\n'
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('已复制卡面全文')
    } catch {
      setStatus('剪贴板不可用，请下载文本或手动复制。')
    }
  }

  return (
    <>
      <div className="row">
        <button className="primary" onClick={copy}>复制 TXT</button>
        <button onClick={() => download((card?.name || sheets[0].title) + '.txt', text)}>下载 TXT</button>
        <span role="status">{status}</span>
      </div>
      {status.startsWith('剪贴板') && (
        <textarea aria-label="卡面全文" readOnly rows={6} value={text} onFocus={e => e.currentTarget.select()} />
      )}
      {sheets.map(sheet => <Engraving key={sheet.role} sheet={sheet} />)}
      {summary && <h3>{summary}</h3>}
    </>
  )
}

function PackLog({ room }: { room: RoomView }) {
  const [selected, setSeat] = useState(room.seat ?? room.watchSeat ?? 0)
  const multi = room.packLog?.some((r: PackSnapshot) => Array.isArray(r.seats))
  const seat = multi ? selected : room.seat ?? room.watchSeat ?? 0
  const record = packRecord(room, seat)
  const chosen = selectedCards(room, seat)
  const base = `包记录_${record.seat}号_${record.seatName}`
  return (
    <>
      <div className="row">
        {multi ? (
          <select aria-label="查看座位" value={seat} onChange={e => setSeat(+e.target.value)}>
            {room.seats?.map((s, i) => <option key={i} value={i}>{i + 1} 号 · {s.name}</option>)}
          </select>
        ) : <h3>{record.seat} 号 · {record.seatName}</h3>}
        <span className="spacer" />
        <button disabled={!record.roundCount} onClick={() => download(base + '.txt', packText(record))}>导出包记录 TXT</button>
        <button disabled={!record.roundCount} onClick={() => download(base + '.json', JSON.stringify(record, null, 2))}>导出包记录 JSON</button>
      </div>
      {!record.roundCount ? <p>当前座位还没有包记录。</p> : (
        <small>共 {record.roundCount} 抓 · 可导入 <a href="/review" target="_blank" rel="noreferrer">轮抓回顾</a> 或 <a href="/deduce" target="_blank" rel="noreferrer">轮抓推演</a></small>
      )}
      {record.rounds.map((r, index) => {
        const picked = r.cards.find(c => c.id === chosen.get(r.pickNo))
        return (
          <details key={seat + '-' + r.pickNo} className="panel" open={index === 0} style={{ padding: 12 }}>
            <summary style={{ fontSize: 15 }}>
              第 {r.pickNo} 抓　{r.count} 张 · 高稀 {r.rareCount} 张 {picked && '　已选 · ' + zh(picked.name)}
            </summary>
            {r.cards.map((c, i) => (
              <details key={i} style={{
                marginTop: 8, padding: '6px 10px', borderLeft: '3px solid ' + (c === picked ? 'var(--brass)' : 'var(--line)'),
                background: c === picked ? 'var(--seal)' : 'var(--deep)',
              }}>
                <summary style={{ fontSize: 14, color: 'var(--paper)' }}>
                  {c === picked && '已选 · '}{c.rare && '★ 高稀　'}{zh(c.name)}　{c.type}　{c.character}
                </summary>
                <p style={{ whiteSpace: 'pre-wrap', userSelect: 'text' }}>{zh(c.body)}</p>
              </details>
            ))}
          </details>
        )
      })}
    </>
  )
}

export function CardExportModal(props: Props) {
  return props.open ? <ExportDialog key={props.initialTab} {...props} /> : null
}

function ExportDialog({ initialTab = 'card', onClose, room, ...props }: Props) {
  const [tab, setTab] = useState<Tab>(initialTab)
  return (
    <Modal title="卡面与轮抓记录" close={onClose}>
      <div className="row" style={{ fontFamily: 'var(--display)' }}>
        <button aria-pressed={tab === 'card'} onClick={() => setTab('card')}>卡面预览与导出 TXT</button>
        <button aria-pressed={tab === 'packlog'} onClick={() => setTab('packlog')}>轮抓包记录</button>
      </div>
      {tab === 'card' ? <Preview {...props} room={room} />
        : room ? <PackLog room={room} /> : <p>存卡不包含包记录，请从轮抓房间查看。</p>}
    </Modal>
  )
}
