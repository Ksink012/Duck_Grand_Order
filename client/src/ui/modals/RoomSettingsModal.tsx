import '../../styles/room-form.css'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { LibraryData } from '../../protocol/types'
import { remoteSession } from '../../runtime/RemoteSession'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { Modal, run } from '../common/Controls'

const witchPack = '074-魔女杯·完整91池'

// 这两包已经并进完整 91 池，再列一次会重复
const mergedPacks = ['072-魔女杯·明池', '073-魔女杯·暗池']
/** 每个房间都是 7 席 */
const SEATS = 7
const PICKS = 10
const RANDOM_PACKS = 5

type Card = LibraryData['cards'][string]
type Preset = 'all' | 'random' | 'witch' | 'custom'
const packOf = (c: Card) => c.pack || '魔法少女'
const packName = (p: string) => p.replace(/^(\d+)-/, '$1 ')

async function fetchCards(key: string): Promise<Card[]> {
  const response = await fetch('/api/library?' + new URLSearchParams({ key }), { cache: 'no-store' })
  const library: LibraryData & { error?: string } = await response.json()
  if (!response.ok || !library.cards) throw Error(library.error || '读取服务器卡库失败')
  const cards = Object.values(library.cards)
  if (!cards.length) throw Error('服务器卡库为空')
  return cards
}
function witchCards(cards: Card[]) {
  const pool = cards.filter(c => c.pack === witchPack)
  if (pool.length) return pool
  // Older libraries may only tag slots, or use the four-pack format.
  const tagged = cards.filter(c => c.witchSlot)
  return tagged.length ? tagged : cards
}
function drawPacks(all: string[]) {
  const left = [...all], out: string[] = []
  while (left.length && out.length < RANDOM_PACKS) out.push(...left.splice(Math.floor(Math.random() * left.length), 1))
  return out.sort()
}

export function RoomSettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <RoomForm onClose={onClose} /> : null
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="rf-row" role="group" aria-label={label}><span>{label}</span><div>{children}</div></div>
}

function Choice<K extends string>({ options, value, onChange }: {
  options: Record<K, string>; value: K; onChange: (k: K) => void
}) {
  return (
    <div className="rf-choice">
      {(Object.keys(options) as K[]).map((k) => (
        <button type="button" key={k} aria-pressed={value === k} onClick={() => onChange(k)}>{options[k]}</button>
      ))}
    </div>
  )
}

function Stepper({ label, value, min, max, onChange }: {
  label: string; value: number; min: number; max: number; onChange: (n: number) => void
}) {
  const [text, setText] = useState<string>()
  const set = (n: number) => onChange(Math.max(min, Math.min(max, Math.round(n) || min)))
  return (
    <div className="rf-step">
      <button type="button" aria-label={label + '减一'} disabled={value <= min} onClick={() => set(value - 1)}>−</button>
      <input inputMode="numeric" aria-label={label} value={text ?? value}
        onChange={(e) => {
          const next = e.target.value.replace(/\D/g, '')
          setText(next)
          if (+next >= min && +next <= max) onChange(+next)
        }}
        onBlur={() => { if (text !== undefined) set(+text); setText(undefined) }} />
      <button type="button" aria-label={label + '加一'} disabled={value >= max} onClick={() => set(value + 1)}>＋</button>
    </div>
  )
}

function RoomForm({ onClose }: { onClose: () => void }) {
  const key = useAuthoritativeStore((s) => s.gmKey)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [mode, setMode] = useState<'both' | 'draft'>('both')
  const [cards, setCards] = useState<Card[]>()
  const [failed, setFailed] = useState('')
  const [preset, setPreset] = useState<Preset>('all')
  const [picked, setPicked] = useState<string[]>([])
  const [packSize, setPackSize] = useState(16)
  const [keepWanted, setKeep] = useState(7)
  const [leftover, setLeftover] = useState<'discard' | 'gm'>('discard')
  const [fill, setFill] = useState<'auto' | 'wait'>('auto')
  const [rate, setRate] = useState<'on' | 'off'>('on')
  const [bots, setBots] = useState<boolean[]>(Array(SEATS).fill(false))
  const witch = preset === 'witch'
  const allPacks = useMemo(() => [...new Set((cards ?? []).map(packOf))].filter((p) => !mergedPacks.includes(p)).sort(), [cards])
  const pool = useMemo(() => {
    if (!cards) return []
    if (witch) return witchCards(cards)
    const chosen = new Set(picked)
    return cards.filter((c) => chosen.has(packOf(c)))
  }, [cards, witch, picked])
  const total = pool.filter((c) => !c.location).length
  const most = Math.floor(total / SEATS)
  const short = !!cards && most < PICKS
  const size = Math.max(1, Math.min(packSize, most || 1))
  const picks = Math.min(size, PICKS)
  const keep = Math.min(keepWanted, picks)
  const computers = bots.filter(Boolean).length

  function load() {
    setFailed('')
    fetchCards(key).then((list) => {
      setCards(list)
      setPicked([...new Set(list.map(packOf))].filter((p) => !mergedPacks.includes(p)).sort())
    }).catch((e: unknown) => setFailed(e instanceof Error ? e.message : '读取服务器卡库失败'))
  }
  useEffect(() => { if (key) load() }, [key])
  function choose(next: Preset) {
    setPreset(next)
    if (next === 'all') setPicked(allPacks)
    if (next === 'random') setPicked(drawPacks(allPacks))
  }
  function edit(next: string[]) {
    setPreset(next.length === allPacks.length ? 'all' : 'custom')
    setPicked(next.sort())
  }

  async function submit() {
    if (busy || !key || !cards || short) return
    setBusy(true)
    const ok = await run(async () => {
      await remoteSession.createRoom({
        name: name.trim() || '时缝之战', mode, flow: mode === 'both', cardIds: pool.map((c) => c.id),
        config: {
          seats: SEATS, witch, packSize: size, picks, keep, autoAI: fill === 'auto', rateWindow: rate === 'on',
          // The engine calls the field pool "field" and manual distribution "assign".
          leftover: leftover === 'gm' ? 'assign' : 'field',
        },
        seats: bots.map((bot, i) => ({ name: (bot ? '电脑' : '座位') + (i + 1), bot })),
      })
    })
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <Modal title="创建房间" close={busy ? undefined : onClose}>
      <form className="room-form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <fieldset disabled={busy}>
          <Row label="房间名">
            <input maxLength={40} value={name} placeholder="时缝之战" aria-label="房间名" onChange={(e) => setName(e.target.value)} />
          </Row>
          <Row label="玩法">
            <Choice options={{ both: '轮抓后对局', draft: '只轮抓' }} value={mode} onChange={setMode} />
          </Row>
          <Row label="卡池">
            <div className="rf-pool">
              {failed ? <p role="alert">{failed} <button type="button" onClick={load}>重试</button></p> : (
                <>
                  <div className="rf-pool-pick">
                    <select aria-label="卡池" value={preset} disabled={!cards} onChange={(e) => choose(e.target.value as Preset)}>
                      <option value="all">全部卡包</option>
                      <option value="random">随机 {RANDOM_PACKS} 包</option>
                      <option value="witch">魔女杯</option>
                      <option value="custom">自选卡包</option>
                    </select>
                    {preset === 'random' && <button type="button" onClick={() => choose('random')}>换一批</button>}
                    <p className={short ? 'short' : undefined}>{!cards ? '正在读取卡库…' : (witch ? '' : picked.length + ' 包，') + '共 ' + total + ' 张'}</p>
                  </div>
                  {cards && !witch && (
                    <>
                      {!!picked.length && <ul className="rf-packs" aria-label="选中的卡包">
                        {picked.map((p) => (
                          <li key={p}>{packName(p)}<button type="button" aria-label={'去掉 ' + packName(p)} onClick={() => edit(picked.filter((x) => x !== p))}>×</button></li>
                        ))}
                      </ul>}
                      <div className="rf-pool-pick">
                        <select aria-label="添加卡包" value="" disabled={picked.length === allPacks.length} onChange={(e) => edit([...picked, e.target.value])}>
                          <option value="">{picked.length === allPacks.length ? '卡包都在里面了' : '＋ 添加卡包'}</option>
                          {allPacks.filter((p) => !picked.includes(p)).map((p) => <option key={p} value={p}>{packName(p)}</option>)}
                        </select>
                        {!!picked.length && <button type="button" onClick={() => {
                          setPreset('custom')
                          setPicked([])
                        }}>清空</button>}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </Row>
          <Row label="7 个座位">
            <div className="rf-seats">
              {bots.map((bot, i) => (
                <button type="button" key={i} aria-pressed={bot} aria-label={'座位 ' + (i + 1) + '，' + (bot ? '电脑' : '玩家')}
                  onClick={() => setBots(bots.map((b, j) => (i === j ? !b : b)))}>
                  <b>{i + 1}</b>{bot ? '电脑' : '玩家'}
                </button>
              ))}
            </div>
          </Row>
          <Row label="每包">
            <Stepper label="每包张数" value={size} min={1} max={Math.max(1, Math.min(99, most))} onChange={setPackSize} />
            <p>张，每人抓 {picks} 张</p>
          </Row>
          <details>
            <summary>更多设置</summary>
            <Row label="从者能力">
              <Stepper label="从者能力数" value={keep} min={1} max={picks} onChange={setKeep} />
              <p>项，从抓到的 {picks} 张里选</p>
            </Row>
            <Row label="多出的牌">
              <Choice options={{ discard: '放进场内池', gm: '我来分配' }} value={leftover} onChange={setLeftover} />
            </Row>
            <Row label="空座和掉线">
              <Choice options={{ auto: '电脑代抓', wait: '等真人' }} value={fill} onChange={setFill} />
            </Row>
            <Row label="观战评价">
              <Choice options={{ on: '开', off: '关' }} value={rate} onChange={setRate} />
            </Row>
          </details>
        </fieldset>
        <footer>
          <span className={short ? 'short' : undefined}>{short ? `牌不够：7 个人各抓 ${PICKS} 张，至少要 ${SEATS * PICKS} 张`
            : `${SEATS - computers} 位玩家${computers ? '，' + computers + ' 个电脑' : ''}`}</span>
          <button className="primary" disabled={!key || busy || !cards || short}>{busy ? '正在创建…' : key ? '创建房间' : '请先登录主持用的账号'}</button>
        </footer>
      </form>
    </Modal>
  )
}
