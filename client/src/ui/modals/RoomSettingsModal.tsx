import { useState } from 'react'
import type { LibraryData } from '../../protocol/types'
import { remoteSession } from '../../runtime/RemoteSession'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { Modal, run } from '../common/Controls'

const witchPack = '074-魔女杯·完整91池'

async function roomCards(key: string, witch: boolean) {
  const response = await fetch('/api/library?' + new URLSearchParams({ key }), { cache: 'no-store' })
  const library: LibraryData & { error?: string } = await response.json()
  if (!response.ok || !library.cards) throw Error(library.error || '读取服务器卡库失败')
  const cards = Object.values(library.cards)
  if (!cards.length) throw Error('服务器卡库为空')
  if (!witch) return cards
  const pool = cards.filter(c => c.pack === witchPack)
  if (pool.length) return pool
  // Older libraries may only tag slots, or use the four-pack format.
  const tagged = cards.filter(c => c.witchSlot)
  return tagged.length ? tagged : cards
}

export function RoomSettingsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <RoomForm onClose={onClose} /> : null
}

function RoomForm({ onClose }: { onClose: () => void }) {
  const key = useAuthoritativeStore(s => s.gmKey)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [mode, setMode] = useState('both')
  const [witch, setWitch] = useState(false)
  const [count, setCount] = useState(6)
  const [packSize, setPackSize] = useState('16')
  const [keep, setKeep] = useState('7')
  const [leftover, setLeftover] = useState('discard')
  const [autoAI, setAutoAI] = useState(true)
  const [rateWindow, setRateWindow] = useState(true)
  const [bots, setBots] = useState<boolean[]>(Array(12).fill(false))
  const seats = witch ? 7 : count
  const size = witch ? Math.min(13, Number(packSize)) : Number(packSize)
  const picks = Math.min(size, 10)

  async function submit() {
    if (busy || !key) return
    setBusy(true)
    const ok = await run(async () => {
      const cards = await roomCards(key, witch)
      if (key !== useAuthoritativeStore.getState().gmKey) throw Error('请重新登录主持席')
      if (cards.filter(c => !c.location).length < seats * size)
        throw Error('卡池不足以分满每包，请减少每包张数')
      await remoteSession.createRoom({
        name: name.trim() || '时缝之战', mode, cardIds: cards.map(c => c.id),
        config: {
          seats, witch, packSize: size, picks, keep: Number(keep), autoAI, rateWindow,
          // The engine calls the field pool "field" and manual distribution "assign".
          leftover: leftover === 'gm' ? 'assign' : 'field',
        },
        seats: bots.slice(0, seats).map((bot, i) => ({ name: (bot ? '电脑' : '座位') + (i + 1), bot })),
      })
    })
    setBusy(false)
    if (ok) onClose()
  }

  return (
    <Modal title="创建联机房间" close={busy ? undefined : onClose}>
      <form onSubmit={e => { e.preventDefault(); void submit() }}>
        <fieldset className="stack" disabled={busy}>
          <div className="row">
            <label>房间名 <input maxLength={40} value={name} placeholder="时缝之战"
              onChange={e => setName(e.target.value)} /></label>
            <div className="choice-group segments" role="group" aria-label="模式">
              <span>模式</span>
              {['both', 'draft'].map((k) => (
                <button type="button" key={k} className="choice-btn"
                  aria-pressed={mode === k} onClick={() => setMode(k)}>
                  {k === 'both' ? '轮抓＋对局' : '仅轮抓'}
                </button>
              ))}
            </div>
          </div>
          <div className="row">
            <label><input type="checkbox" checked={witch} onChange={e => setWitch(e.target.checked)} /> 魔女模式</label>
            <div className="choice-group segments" role="group" aria-label="座位数">
              <span>座位数</span>
              {(witch ? [7] : [2, 3, 4, 5, 6]).map((n) => (
                <button type="button" key={n} className="choice-btn"
                  aria-pressed={seats === n} disabled={witch} onClick={() => setCount(n)}>
                  {n}
                </button>
              ))}
            </div>
          </div>
          {witch && <aside className="paper">
            <strong>魔女杯 · 固定七席</strong>
            使用「{witchPack}」。共公开四十九张牌，每席另获一个暗池角色的六张牌信息。每包最多十三张。
          </aside>}
          <div className="row">
            <label>每包张数 <input type="number" min={1} max={witch ? 13 : undefined} required
              value={witch && +packSize > 13 ? 13 : packSize} onChange={e => setPackSize(e.target.value)} /></label>
            <label>保留张数 <input type="number" min={1} max={picks} required
              value={keep} onChange={e => setKeep(e.target.value)} /></label>
            <div className="choice-group segments" role="group" aria-label="余数处理">
              <span>余数处理</span>
              {['discard', 'gm'].map((k) => (
                <button type="button" key={k} className="choice-btn"
                  aria-pressed={leftover === k} onClick={() => setLeftover(k)}>
                  {k === 'discard' ? '丢入场内' : '交主持人分配'}
                </button>
              ))}
            </div>
          </div>
          <small>每席抓取 {picks} 轮，保留张数不能超过抓取轮数。</small>
          <div className="row">
            <label><input type="checkbox" checked={autoAI} onChange={e => setAutoAI(e.target.checked)} /> 自动电脑代抓</label>
            <label><input type="checkbox" checked={rateWindow} onChange={e => setRateWindow(e.target.checked)} /> 观战评价</label>
          </div>
          <h3>座位预设 · 选中后由电脑补位</h3>
          <div className="row">
            {bots.slice(0, seats).map((bot, i) => (
              <button type="button" key={i} aria-pressed={bot}
                onClick={() => setBots(bots.map((b, j) => i === j ? !b : b))}>
                {i + 1} 席 · {bot ? '电脑' : '空位'}
              </button>
            ))}
          </div>
          {!key && <small>请先登录主持席</small>}
          <button className="primary" disabled={!key}>{busy ? '正在创建…' : '创建房间'}</button>
        </fieldset>
      </form>
    </Modal>
  )
}
