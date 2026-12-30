import { useEffect, useState } from 'react'
import type { ChainMode, MyCardSummary } from '../../protocol/types'
import { deleteMyCard, listMyCards, renameMyCard, startQuickGame, type QuickGamePayload } from '../../runtime/accountApi'
import { getMaps } from '../../runtime/engineBridge'
import { remoteSession } from '../../runtime/RemoteSession'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { zh } from '../common/labels'
import { readableError, toggle } from '../common/uiHelpers'
import { CardExportModal } from '../draft/CardExportModal'

export function MyCardsPanel() {
  const account = useAuthoritativeStore(s => s.account?.name)
  return <Collection key={account} />
}

function Collection() {
  const [cards, setCards] = useState<MyCardSummary[]>([])
  const [refresh, reload] = useState(0)
  const [busy, setBusy] = useState<'load' | 'edit' | 'game' | null>('load')
  const [error, setError] = useState('')
  const [edit, setEdit] = useState<{ id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState('')
  const [preview, setPreview] = useState<MyCardSummary | null>(null)
  const [mine, setMine] = useState('')
  const [foes, setFoes] = useState<string[]>([])
  const maps = Object.values(getMaps())
  const [mapId, setMap] = useState('chains')
  const [mode, setMode] = useState<QuickGamePayload['mode']>('su')
  const [chainMode, setChain] = useState<ChainMode>(() => useAuthoritativeStore.getState().lastChainMode)
  const own = cards.find(c => c.id === mine) ?? cards[0]
  const opponents = cards.filter(c => foes.includes(c.id))

  useEffect(() => {
    let active = true
    setBusy('load')
    setError('')
    listMyCards().then(list => {
      if (!active) return
      setCards(list)
      setFoes(ids => ids.filter(id => list.some(c => c.id === id)))
      setEdit(null)
      setDeleting('')
    }).catch(e => { if (active) setError(readableError(e)) })
      .finally(() => { if (active) setBusy(null) })
    return () => { active = false }
  }, [refresh])

  async function perform(kind: 'edit' | 'game', task: () => Promise<void>) {
    if (busy) return
    setBusy(kind)
    setError('')
    try {
      await task()
      setEdit(null)
      setDeleting('')
    } catch (e) {
      setError(readableError(e))
    } finally {
      setBusy(null)
    }
  }

  async function launch() {
    const res = await startQuickGame({ mine: own.id, foes, mapId, mode, chainMode })
    await remoteSession.resume({ channel: 'game', id: res.id, token: res.token, role: res.roles[0] })
    // resume 在连接失败时自行重置会话，不会向调用者抛错。
    if (useAuthoritativeStore.getState().gameId !== res.id)
      throw new Error('对局已创建，连接未完成。请在账号的对局列表中重新进入。')
  }

  return (
    <section className="stack" aria-label="我的卡" style={{ fontFamily: 'var(--display)', overflowWrap: 'anywhere' }}>
      <div className="row">
        <h2>我的卡</h2><small>{cards.length} / 40</small>
        <span className="spacer" />
        <button disabled={!!busy} onClick={() => reload(n => n + 1)}>{busy === 'load' ? '读取中…' : '刷新'}</button>
      </div>
      {error && <p role="alert" style={{ color: 'var(--gold)' }}>{error}</p>}
      {!cards.length && !busy && !error && (
        <div className="panel stack" style={{ padding: 20 }}>
          <h3>还没有成卡</h3>
          <p>轮抓结束后，完成从者建卡并保存。回到这里就能预览、导出，或挑选成卡开一场小对战。</p>
        </div>
      )}
      {!!cards.length && (
        <fieldset disabled={!!busy} className="stack">
          <div className="collection-grid">
            {cards.map(c => {
              const selected = own.id === c.id
              const foe = foes.includes(c.id)
              return (
                <article key={c.id} className="panel stack" style={{
                  padding: 13, gap: 8, borderLeft: '3px solid ' + (selected ? 'var(--brass)' : 'var(--line)'),
                }}>
                  <div className="row">
                    <h3>{zh(c.name)}</h3>
                    <small>{zh(c.cls)} · {zh(c.trueName) || '真名未定'}</small>
                    <span className="spacer" />
                    <small>{c.hasUsurper ? '御主 · ' + (c.usurperName || '未命名') : '默认御主'}</small>
                  </div>
                  <p>{c.abilities.map(a => zh(a.name)).join('、')}</p>
                  <div className="row">
                    <button aria-pressed={selected} onClick={() => setMine(c.id)}>{selected ? '己方' : '设为己方'}</button>
                    <label className="row">
                      <input type="checkbox" style={{ accentColor: 'var(--seal)' }} checked={foe}
                        disabled={!foe && foes.length >= 6} onChange={() => setFoes(ids => toggle(ids, c.id))} />
                      勾为对手
                    </label>
                    <span className="spacer" />
                    <button onClick={() => setPreview(c)}>预览 / 导出</button>
                    <button onClick={() => { setDeleting(''); setEdit({ id: c.id, name: c.name }) }}>改名</button>
                    <button onClick={() => { setEdit(null); setDeleting(c.id) }}>删除</button>
                  </div>
                  {edit?.id === c.id && (
                    <form className="row" onSubmit={e => {
                      e.preventDefault()
                      if (edit.name.trim()) void perform('edit', async () => {
                        const updated = await renameMyCard(c.id, edit.name.trim())
                        setCards(list => list.map(item => item.id === c.id ? updated : item))
                      })
                    }}>
                      <input autoFocus aria-label="成卡新名称" maxLength={30} value={edit.name}
                        onChange={e => setEdit({ id: c.id, name: e.target.value })} />
                      <button className="primary" disabled={!edit.name.trim()}>保存</button>
                      <button type="button" onClick={() => setEdit(null)}>取消</button>
                    </form>
                  )}
                  {deleting === c.id && (
                    <div className="row">
                      删除「{zh(c.name)}」后无法恢复。
                      <button className="primary" onClick={() => perform('edit', async () => {
                        await deleteMyCard(c.id)
                        setCards(list => list.filter(item => item.id !== c.id))
                        setFoes(ids => ids.filter(id => id !== c.id))
                      })}>确认删除</button>
                      <button onClick={() => setDeleting('')}>取消</button>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
          <div className="stack" style={{ background: 'var(--deep)', borderTop: '3px double var(--brass)', padding: 14, gap: 10 }}>
            <div className="row"><h3>小对战</h3>己方 · {zh(own.name)}</div>
            <p>对手（{foes.length} / 6） {opponents.map(c => zh(c.name)).join('、') || '勾选一至六张成卡，可与己方镜像对战。'}</p>
            <div className="row">
              <label>地图 <select value={mapId} onChange={e => setMap(e.target.value)}>
                {maps.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select></label>
              <div className="choice-group segments" role="group" aria-label="操控">
                <span>操控</span>
                {(['su', 's', 'u'] as const).map((k) => (
                  <button type="button" key={k} className="choice-btn"
                    aria-pressed={mode === k} onClick={() => setMode(k)}>
                    {({ su: '双控', s: '仅从者', u: '仅御主' })[k]}
                  </button>
                ))}
              </div>
              <div className="choice-group segments" role="group" aria-label="连锁">
                <span>连锁</span>
                {(['auto', 'strict', 'off'] as const).map((k) => (
                  <button type="button" key={k} className="choice-btn"
                    aria-pressed={chainMode === k} onClick={() => setChain(k)}>
                    {({ auto: '自动', strict: '严格', off: '关闭' })[k]}
                  </button>
                ))}
              </div>
            </div>
            <button className="primary" disabled={!foes.length || !maps.length} onClick={() => perform('game', launch)}>
              {busy === 'game' ? '正在进入对局…' : '用所选成卡开小对战'}
            </button>
          </div>
        </fieldset>
      )}
      <CardExportModal open={!!preview} card={preview} onClose={() => setPreview(null)} />
    </section>
  )
}
