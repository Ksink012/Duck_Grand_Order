import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { LibraryCard, LibraryData } from '../../protocol/types'
import { deleteLibraryPack, fetchLibrary, getGmKey, saveLibraryPack } from '../../runtime/accountApi'
import { getEngines } from '../../runtime/engineBridge'
import { useAuthoritativeStore } from '../../stores/authoritative'
import { zh } from '../common/labels'
import { readableError } from '../common/uiHelpers'

const pageSize = 60
const packOf = (c: LibraryCard) => c.pack || '魔法少女'
const typeOf = (c: LibraryCard) => c.location ? '地点大奖' : c.type === 'noble' ? '宝具' : '技能'

export function LibraryPanel() {
  const gmKey = useAuthoritativeStore(s => s.gmKey) || getGmKey()
  return <Browser key={gmKey} gmKey={gmKey} />
}

function Browser({ gmKey }: { gmKey: string }) {
  const [library, setLibrary] = useState<LibraryData>()
  const [server, setServer] = useState(false)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [refresh, reload] = useState(0)
  const [query, setQuery] = useState('')
  const [pack, setPack] = useState('')
  const [type, setType] = useState('')
  const [page, setPage] = useState(1)

  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    fetchLibrary(gmKey).then(({ data, source }) => {
      if (!active) return
      setServer(source === 'server')
      setLibrary(data)
      setPage(1)
      setPack('')
    }).catch(e => { if (active) setError(readableError(e)) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [gmKey, refresh])

  const cards = useMemo(() => Object.values(library?.cards ?? {}), [library])
  const packs = useMemo(() => [...new Set([...(library?.packs ?? []), ...cards.map(packOf)])], [cards, library])
  const results = useMemo(() => {
    const key = query.trim().toLowerCase()
    return cards.filter(c => (!pack || packOf(c) === pack) && (!type || typeOf(c) === type)
      && (!key || [c.name, c.character, c.body].some(s => s?.toLowerCase().includes(key))))
  }, [cards, pack, query, type])
  const pages = Math.max(1, Math.ceil(results.length / pageSize))

  function resetFilters(nextPack = '') {
    setQuery('')
    setType('')
    setPack(nextPack)
    setPage(1)
  }

  return (
    <section className="stack" aria-label="素材库" style={{ fontFamily: 'var(--display)', overflowWrap: 'anywhere' }}>
      <div className="row">
        <h2>素材库</h2>
        {library && <span style={{ border: '1px solid var(--line)', color: 'var(--gold)', padding: '2px 8px' }}>
          {server ? '服务器素材库' : '内置素材库（只读）'}
        </span>}
        <span className="spacer" />
        <button disabled={busy} onClick={() => reload(n => n + 1)}>{busy ? '读取中…' : '刷新'}</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {gmKey && library && (
        <details className="panel" style={{ padding: 12 }}>
          <summary style={{ fontSize: 15 }}>管理员 · 导入 / 删除卡包</summary>
          {!server && <p>未能读取服务器素材库。请检查登录状态和连接后刷新。</p>}
          <PackEditor gmKey={gmKey} packs={packs} disabled={busy || !server}
            onBusy={setBusy} onSaved={(data, name) => { setLibrary(data); resetFilters(name) }} />
        </details>
      )}
      {library && <>
        <div className="row">
          <input type="search" aria-label="搜索卡牌" placeholder="搜索卡名、角色或正文" style={{ flex: '1 1 200px' }}
            value={query} onChange={e => { setQuery(e.target.value); setPage(1) }} />
          <select aria-label="卡包" value={pack} style={{ maxWidth: '100%' }}
            onChange={e => { setPack(e.target.value); setPage(1) }}>
            <option value="">全部卡包</option>
            {packs.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
          <div className="choice-group segments" role="group" aria-label="类型">
            {['', '技能', '宝具', '地点大奖'].map((k) => (
              <button type="button" key={k} className="choice-btn"
                aria-pressed={type === k} onClick={() => { setType(k); setPage(1) }}>
                {k || '全部'}
              </button>
            ))}
          </div>
          <button onClick={() => resetFilters()}>重置</button>
        </div>
        <div className="row">
          <span aria-live="polite">{results.length} / {cards.length} 张</span>
          <span className="spacer" />
          <button disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{page} / {pages}</span>
          <button disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</button>
        </div>
        {!results.length && <p>没有符合条件的卡牌，请换个关键词或重置筛选。</p>}
        <div key={JSON.stringify([page, query, pack, type])} className="collection-grid">
          {results.slice((page - 1) * pageSize, page * pageSize).map(c => (
            <article key={c.id} className="panel stack" style={{
              padding: 14, gap: 7, borderTop: '2px solid ' + (c.hr ? 'var(--brass)' : 'var(--line)'),
            }}>
              <div className="row">
                <h3>{zh(c.name)}</h3>
                <span className="spacer" />
                {c.hr && <strong style={{ color: 'var(--brass)' }}>★ 高稀</strong>}
                <span>{typeOf(c)}</span>
              </div>
              <small>{[c.character, c.source, c.location, packOf(c)].filter(Boolean).join(' · ')}</small>
              <p style={{ whiteSpace: 'pre-wrap', userSelect: 'text' }}>{zh(c.body)}</p>
            </article>
          ))}
        </div>
      </>}
    </section>
  )
}

interface EditorProps {
  gmKey: string
  packs: string[]
  disabled: boolean
  onBusy: (busy: boolean) => void
  onSaved: (data: LibraryData, selected: string) => void
}

function PackEditor({ gmKey, packs, disabled, onBusy, onSaved }: EditorProps) {
  const [name, setName] = useState('')
  const [pool, setPool] = useState('dark')
  const [text, setText] = useState('')
  const [target, setTarget] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [notice, setNotice] = useState('')

  async function importPack(e: FormEvent) {
    e.preventDefault()
    const pack = name.trim()
    if (disabled || !pack || !text.trim()) return
    onBusy(true)
    setNotice('')
    try {
      const file = pack + '.txt'
      const parsed: Omit<LibraryCard, 'id'>[] = getEngines().Parser.parse(text, { pool, file })
      if (!parsed.length) throw new Error('没有识别到卡牌，请用【卡名】开始每张卡。')
      const entries = parsed.map(c => ({ ...c, upload: 0 }))
      const group = entries.every(c => c.location) ? 'prize' : pool
      const data = await saveLibraryPack({ pack, entries, files: [{ name: file, group }] }, gmKey)
      onSaved(data, pack)
      setNotice('已导入「' + pack + '」，共处理 ' + parsed.length + ' 条。')
      setName('')
      setText('')
      setConfirm(false)
    } catch (e) {
      setNotice(readableError(e))
    } finally {
      onBusy(false)
    }
  }

  async function remove() {
    if (disabled || !target || !confirm) return
    onBusy(true)
    setNotice('')
    try {
      onSaved(await deleteLibraryPack(target, gmKey), '')
      setNotice('已删除「' + target + '」。')
      setTarget('')
    } catch (e) {
      setNotice(readableError(e))
    } finally {
      setConfirm(false)
      onBusy(false)
    }
  }

  return (
    <fieldset className="stack" disabled={disabled} style={{ paddingTop: 12 }}>
      <form className="stack" onSubmit={importPack}>
        <div className="row">
          <input required maxLength={40} placeholder="新卡包名称" aria-label="新卡包名称" value={name}
            onChange={e => setName(e.target.value)} />
          <div className="choice-group segments" role="group" aria-label="卡池">
            {['dark', 'open'].map((k) => (
              <button type="button" key={k} className="choice-btn"
                aria-pressed={pool === k} onClick={() => setPool(k)}>
                {k === 'dark' ? '暗池' : '明池'}
              </button>
            ))}
          </div>
          <button className="primary" disabled={!name.trim() || !text.trim()}>导入卡包</button>
        </div>
        <textarea required rows={5} aria-label="卡牌文本" placeholder={'【卡名】——角色（出处）\n在下一行填写能力正文。'}
          value={text} onChange={e => setText(e.target.value)} />
      </form>
      <div className="row" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
        <select aria-label="待删除的卡包" value={target} style={{ maxWidth: '100%' }}
          onChange={e => { setTarget(e.target.value); setConfirm(false); setNotice('') }}>
          <option value="">选择待删除的卡包</option>
          {packs.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
        {confirm ? <>
          <p>将删除「{target}」和包内全部素材，无法恢复。</p>
          <button className="primary" onClick={remove}>确认删除</button>
          <button onClick={() => setConfirm(false)}>取消</button>
        </> : <button disabled={!target} onClick={() => setConfirm(true)}>删除卡包</button>}
      </div>
      {notice && <p role="status" style={{ color: 'var(--gold)' }}>{notice}</p>}
    </fieldset>
  )
}
